/**
 * @file src/models/schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Central Zod request-body schemas for every AIMEAT API domain (identity, auth, memory,
 *   actions, work queue, disputes, boards, federation, admin, wallet, storage, schema-locking, consent,
 *   TOTP), plus the `validateBody()` Express middleware factory that enforces them and returns the
 *   standard error envelope on failure.
 *
 * @structure
 *   - Identity/Auth: OwnerRegistrationSchema, AgentRegistrationSchema, TokenRequestSchema, OtkGenerateSchema
 *   - Memory/Actions: MemoryWriteSchema, MemoryUpdateSchema, ActionPublishSchema, ActionPricingSchema
 *   - Work/Disputes: WorkRequestSchema, WorkBatchSchema, WorkDeliverySchema, DisputeOpenSchema
 *   - Boards/Federation/Admin: BoardCreateSchema, PeeringRequestSchema, ConfigUpdateSchema, RoleGrantSchema
 *   - validateBody(schema, nodeId, refuse?): Express middleware wiring a schema to the request pipeline
 *
 * @version-history
 *   2027-01-02 — MemoryWriteSchema and MemoryUpdateSchema take visibility `workspace` with workspace_refs or
 *     workspace_ref, the six words a stored file takes (Core DATA-06).
 *   2026-12-30 — The display name of a new account and a new agent is shownName: no character that cannot be
 *     seen (security review portion 98).
 *   2026-12-27 — MemoryWriteBodySchema and MemoryUpdateBodySchema: the two routes take the tags a record
 *     already has, and the memory service asks the limit with the record in hand.
 *   2026-12-27 — The memory schemas read the tag limit from utils/memory-tags.ts, unchanged (security review portion 72/73, 72-4).
 *   2026-12-27 — A report takes every kind of content, and a role change the moderator role (consumer accounts phase 5).
 *   2026-12-26 — A memory write and update take ttl_hours null (no end) and 0 (the same) and refuse a
 *     negative one (utils/memory-lifetime.ts, which holds the limit); a published action's schemas and
 *     annotation have a size limit (security review U8).
 *   2026-12-24 — PeerSupportSchema for PUT /v1/federation/peers/:nodeId/support.
 *   2026-12-23 — PeeringDecisionSchema takes `replace_key`, the key of the held peer an approval replaces.
 *   2026-12-23 — OfferAnswerSchema: the number of the partial offer a requester accepts or rejects.
 *   2026-12-21 — GhiiLoginSchema takes `key`, a code key alone, in place of username and password.
 *   2026-12-06 — validateBody takes an optional `refuse`: a route whose refusal is designed to look the
 *     same as another one (a one-time link's 404 LINK_NOT_VALID) answers its own response instead of the
 *     400 VALIDATION_ERROR.
 *   2026-12-04 — DistributionGroupNameSchema, DistributionMemberSchema and DistributionPackageSchema for
 *     /v1/package-distribution/groups (AIMEAT groups).
 *   2026-11-28 — PackageGrantRebindSchema for POST /v1/package-entitlements/:nodeId/rebind: the body
 *     was read by hand; public_key and url are now type-checked and bounded (secaudit2026nov26).
 *   2026-11-21 — ExtensionInstallSchema.manifest over 100 000 characters is refused with a message that
 *     names the ceiling and the compact output schema that keeps a manifest under it.
 *   2026-11-15 — WorkRequestSchema.input and WorkDeliverySchema.output are JSON objects again (they
 *     were z.unknown() since 2026-02-26), as the MCP tools take them; output stays optional here.
 *   2026-11-08 — ConsentCreateSchema takes `role` (read | write) for POST /v1/consent: what the
 *     recipient may do, never read off the purpose text.
 *   2026-11-02 — TwoStepStartSchema and TwoStepFinishSchema for POST /v1/ghii/login/two-step/start and
 *     /finish (required two-step sign-in).
 *   2026-10-31 — PeerSettlementCeilingSchema for PUT /v1/federation/peers/:nodeId/settlement-ceiling
 *     (secaudit2026oct31w2 round 10).
 *   2026-10-30 — ChunkedUploadInitSchema takes `store` (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   Board limits — 2026-12-22 — BoardCreateSchema.allowed_gaiis takes 500 names, BoardPostSchema.ttl_hours
 *     a year, and BoardPostSchema takes max_cost (security review portion 32: F-f1025f0931, F-26f9607327,
 *     F-b74aa5bba3).
 *   String limits — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   Field errors — 2026-10-27 — validateBody answers through models/validation-issues.ts: each detail
 *     carries a code and the limit, and the messages follow the caller's language; it was a fixed
 *     English "Request body validation failed" with Zod's own wording per field.
 *   Board starting level — 2026-10-18 — BoardCreateSchema.visibility is optional; the service gives an
 *     absent one the node's starting level (services/content-defaults.ts; plan doc-mvcn6c7e4e5q, V5.3).
 *   Organisation boards — 2026-10-17 — BoardCreateSchema.visibility also takes `organism:<id>`; the
 *     service decides membership (services/board-write.ts; plan doc-mvcn6c7e4e5q, V3.5).
 *   Organism visibility — 2026-10-17 — MemoryWriteSchema, MemoryUpdateSchema and ChunkedUploadInitSchema
 *     take 'organism:<organism id>' (utils/visibility-words.ts); the chunked init takes 'members' too,
 *     as POST /v1/storage does (plan doc-mvcn6c7e4e5q, V3.2/V3.3).
 *   Dispute verdict — 2026-10-15 — OperatorRulingSchema.ruling is one of DISPUTE_VERDICTS (requester_wins, provider_wins, split), as openapi.yaml states; it took any text (feature-list audit #143).
 *   Consent reach — 2026-10-12 — ConsentCreateSchema takes `local`, `federation`, `auth` and the
 *     deprecated aliases `private` and `dmz`, with no default: the service decides it by version
 *     (utils/consent-reach.ts, Core 2026-11 AUTHZ-18).
 *   Action pacing — 2026-10-11 — ActionPricingSchema takes toll_morsels, the pacing amount per use;
 *     base_morsels (the 3.x morsel price) is optional and read as pacing until 4.0.0, and pricing is
 *     optional on publish (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   Board provenance — 2026-10-08 — BoardPostSchema and BoardReplySchema take ai_provenance and
 *     ai_provenance_id (aiprov D5); the objects stripped both, so a REST declaration vanished.
 *   POST /v1/memory lock — 2026-10-06 — MemoryWriteSchema takes expected_version (secaudit 2026-10
 *     follow-up, Part B).
 *   Chunked upload binding — 2026-09-29 — ChunkedUploadInitSchema takes 'workspace' visibility and
 *     group_id / workspace_ref / workspace_refs, the binding POST /v1/storage already took.
 *   Semantic prefixes — 2026-09-08 — SemanticAnnotationSchema refuses a prefix no @context defines.
 *     It was `.passthrough()` with nothing checked, so `{"@type": "foo:Bar"}` was stored and served
 *     as though it meant something; it expands to nothing in any JSON-LD processor.
 *   Board rules — 2026-08-30 — BoardRulesSchema (posting, categories, default_ttl_hours, post_cost)
 *     on BoardCreateSchema, and BoardPostUpdateSchema (ttl_hours or resolved: true), RFC §27.
 *   Password floor unsplit — 2026-08-12 — GhiiRegistrationSchema drops password.min(8). The rule was
 *     duplicated in validatePasswordStrength, and the schema copy answered first, so a short password
 *     came back VALIDATION_ERROR instead of the WEAK_PASSWORD the route documents and clients branch on.
 *   Text limits raised — 2026-07-30 — descriptions/reasons/messages to 10 000, bodies to 200 000.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { z } from 'zod';
import { annotationErrors } from '../utils/onto-context.js';
import { lifetimeFormProblem } from '../utils/memory-lifetime.js';
import { MEMORY_TAGS_MAX, MEMORY_TAG_LENGTH_MAX, RESTORED_TAGS_MAX, RESTORED_TAG_LENGTH_MAX } from '../utils/memory-tags.js';
import { AiProvenanceBodyFields } from '../tool-catalog/ai-provenance-schema.js';
import { storedVisibilitySchema } from '../utils/visibility-words.js';
import { areWorkspaceRefs, isWorkspaceRef } from '../utils/workspace-ref.js';
import { INPUT_LIMITS, boundedJson, shownName } from './input-limits.js';
import { FLAG_TARGET_ID_MAX, FLAG_TARGET_TYPES } from './tool-input-vocabulary.js';

// ── Semantic Ontology (Phase 0.7b) ─────────────────────────

/**
 * A JSON-LD annotation, and the one thing about it this node checks: every prefix it names must
 * resolve. `.passthrough()` stays — an ontology-specific field is the whole point of the block —
 * but a prefix nobody declared is not an extra field, it is a claim that expands to nothing.
 *
 * A BARE type (`"@type": "LocalBusiness"`) is untouched: that is how schema.org is written, and it
 * resolves against the document's default vocabulary rather than a prefix. Only `p:X` is checked,
 * and only for whether `p` was defined — never for whether that vocabulary has such a term, which
 * this node cannot know. → src/utils/onto-context.ts
 */
export const SemanticAnnotationSchema = z.object({
    '@context': z.record(z.string(), z.string().max(INPUT_LIMITS.url)).optional(),
    '@type': z.string().max(INPUT_LIMITS.url).optional(),
}).passthrough().superRefine((value, ctx) => {
    for (const message of annotationErrors(value)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    }
});

// ── Personal Nodes ──────────────────────────────────────────

export const AnchorRequestSchema = z.object({
    node_id: z.string().min(3).max(80).regex(/^personal-[a-z0-9][a-z0-9-]*[a-z0-9]$/),
    owner_name: z.string().min(3).max(64),
    public_key: z.string().min(10).max(INPUT_LIMITS.text),
    agent_gaiis: z.array(z.string().max(INPUT_LIMITS.id)).optional(),
    visibility: z.enum(['private', 'public']).optional(),
});

export const VisibilityUpdateSchema = z.object({
    visibility: z.enum(['private', 'public']),
});

// ── Identity ────────────────────────────────────────────────

export const OwnerRegistrationSchema = z.object({
    name: z.string().min(3).max(64).regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/),
    public_key: z.string().min(1).max(INPUT_LIMITS.text),
    display_name: shownName(128).optional(),
});

export const AgentRegistrationSchema = z.object({
    name: z.string().min(3).max(64).regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/),
    owner: z.string().min(3).max(64),
    display_name: shownName(128).optional(),
    description: z.string().max(10_000).optional(),
    capabilities: z.array(z.string().max(INPUT_LIMITS.id)).optional(),
    scopes: z.array(z.string().max(64)).max(50).optional(),
    mode: z.enum(['autonomous', 'interactive', 'task-runner', 'coordinator', 'workstation']).optional(),
});

// ── Auth ────────────────────────────────────────────────────

export const TokenRequestSchema = z.object({
    gaii: z.string().min(1).max(INPUT_LIMITS.id),
    timestamp: z.string().min(1).max(INPUT_LIMITS.id),
    signature: z.string().min(1).max(INPUT_LIMITS.text),
});

export const OwnerTokenRequestSchema = z.object({
    owner: z.string().min(1).max(INPUT_LIMITS.id),
    timestamp: z.string().min(1).max(INPUT_LIMITS.id),
    signature: z.string().min(1).max(INPUT_LIMITS.text),
});

export const AuthTokenRequestSchema = z.object({
    gaii: z.string().min(1).max(INPUT_LIMITS.id).optional(),
    owner: z.string().min(1).max(INPUT_LIMITS.id).optional(),
    timestamp: z.string().min(1).max(INPUT_LIMITS.id),
    signature: z.string().min(1).max(INPUT_LIMITS.text),
});

export const OtkGenerateSchema = z.object({
    action: z.string().min(1).max(INPUT_LIMITS.id),
    params: z.record(z.string(), z.unknown()),
    ttl_minutes: z.number().int().positive().max(1440).optional(),
});

// ── Memory ──────────────────────────────────────────────────

/** A record's lifetime in hours; null for no end. The sentence of a refusal is the memory service's own, and so is the limit, which the stored lifetime passes. */
const MemoryLifetimeSchema = z.number().nullable().superRefine((hours, ctx) => {
    const problem = lifetimeFormProblem(hours);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** The workspaces a record at visibility `workspace` is shared with, as a list or as one string. */
const MemoryWorkspaceFields = {
    workspace_refs: z.array(z.string().max(200).refine(isWorkspaceRef, 'must be "<organism id>/<workspace id>"')).max(50).optional(),
    workspace_ref: z.string().max(2000).refine(areWorkspaceRefs, 'must be "<organism id>/<workspace id>", several separated by spaces').optional(),
};

export const MemoryWriteSchema = z.object({
    key: z.string().min(1).max(256),
    value: z.unknown(),
    // 'organism:<organism id>' too: the active members of one organism (utils/visibility-words.ts).
    visibility: storedVisibilitySchema.optional(),
    group_id: z.string().max(INPUT_LIMITS.id).optional(),
    ...MemoryWorkspaceFields,
    tags: z.array(z.string().max(MEMORY_TAG_LENGTH_MAX)).max(MEMORY_TAGS_MAX).optional(),
    ttl_hours: MemoryLifetimeSchema.optional(),
    // Optimistic lock: the version the caller read; a write over a changed record is refused with
    // VERSION_CONFLICT. aimeat_memory_write publishes it on every surface (secaudit 2026-10 follow-up, Part B).
    expected_version: z.number().int().nonnegative().optional(),
    // Owner-session only: target GAII to store this entry under one of the
    // owner's own agents (instead of the owner's GHII). Anyone else who names another identity gets 403.
    agent: z.string().max(INPUT_LIMITS.id).optional(),
    /**
     * Attach an ALREADY-MINTED AI provenance record to this write (TARGET-058) — typically the one
     * `/v1/ai/complete` returned in `meta.provenance`. This is the publish path: the record is
     * minted private at generation and becomes anonymously resolvable exactly while the item
     * carrying it is public. It must belong to the caller's own account, or the write is refused.
     */
    ai_provenance_id: z.string().max(100).optional(),
});

export const MemoryUpdateSchema = z.object({
    value: z.unknown().optional(),
    visibility: storedVisibilitySchema.optional(),
    group_id: z.string().max(INPUT_LIMITS.id).optional(),
    ...MemoryWorkspaceFields,
    tags: z.array(z.string().max(MEMORY_TAG_LENGTH_MAX)).max(MEMORY_TAGS_MAX).optional(),
    ttl_hours: MemoryLifetimeSchema.optional(),
    version: z.number().int().nonnegative(),
    /** See MemoryWriteSchema.ai_provenance_id. Must belong to the caller's own account. */
    ai_provenance_id: z.string().max(100).optional(),
});

/**
 * The tags of a request that writes one record, before the record is read: up to what a restore stores. The
 * limit of a write (20 tags of 64 characters) is asked where the stored record is known, because the tags a
 * record already has are accepted unchanged (utils/memory-tags.ts batchTags).
 */
export const SentMemoryTagsSchema = z.array(z.string().max(RESTORED_TAG_LENGTH_MAX)).max(RESTORED_TAGS_MAX);

/** The body of POST /v1/memory. */
export const MemoryWriteBodySchema = MemoryWriteSchema.extend({ tags: SentMemoryTagsSchema.optional() });

/** The body of PUT /v1/memory/:key. */
export const MemoryUpdateBodySchema = MemoryUpdateSchema.extend({ tags: SentMemoryTagsSchema.optional() });

// ── Actions ─────────────────────────────────────────────────

// An action carries a PACING amount, never a morsel price (ruling
// decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa, 2026-10-11). `toll_morsels` is the
// pacing amount per use, within the 100 every pacing amount shares (TOLL_MORSELS_MAX) and the node
// ceiling the route applies. `base_morsels` is the 3.x morsel price, parsed so that the route can
// refuse it by name (services/catalogue/action-pacing.ts). No amount sent: the node default on publish, the
// stored amount on update. `per_unit` is pacing per 1000 units, declared and not charged anywhere.
export const ActionPricingSchema = z.object({
    toll_morsels: z.number().int().nonnegative().max(100).optional(),
    base_morsels: z.number().int().nonnegative().optional(),
    per_unit: z.object({
        unit: z.string().max(INPUT_LIMITS.name),
        morsels_per_1000: z.number(),
    }).optional(),
});

export const ActionPublishSchema = z.object({
    id: z.string().min(1).max(128).regex(/^[a-z0-9][a-z0-9_-]{0,126}[a-z0-9]$/),
    display_name: z.string().min(1).max(256),
    description: z.string().min(1).max(10_000),
    category: z.string().max(64).optional(),
    input_schema: boundedJson(z.record(z.string(), z.unknown())),
    output_schema: boundedJson(z.record(z.string(), z.unknown())),
    pricing: ActionPricingSchema.optional(),
    estimated_time_seconds: z.number().int().positive().optional(),
    max_input_size_bytes: z.number().int().positive().optional(),
    tags: z.array(z.string().max(64)).max(20).optional(),
    webhook_url: z.string().url().max(2048).optional(),
    semantic: boundedJson(SemanticAnnotationSchema).optional(),
});

export const ActionUpdateSchema = z.object({
    display_name: z.string().min(1).max(256).optional(),
    description: z.string().min(1).max(10_000).optional(),
    category: z.string().max(64).optional(),
    // Their size is asked by the route (jsonGrownOverLimit), which sees the stored action.
    input_schema: z.record(z.string(), z.unknown()).optional(),
    output_schema: z.record(z.string(), z.unknown()).optional(),
    pricing: ActionPricingSchema.optional(),
    estimated_time_seconds: z.number().int().positive().optional(),
    max_input_size_bytes: z.number().int().positive().optional(),
    tags: z.array(z.string().max(64)).max(20).optional(),
    semantic: SemanticAnnotationSchema.optional(),
});

// ── Work Queue ──────────────────────────────────────────────

/**
 * A work item's input and a delivery's output: a JSON object, as the MCP tools take them (decision
 * 2026-11-15). Text, a number, an array or null is refused, and the refusal reads "expected object".
 * Rows stored while these were z.unknown() (2026-02-26 to 2026-11-15) may hold any value; every
 * reader passes them through, and services/work/internal/task-bridge.ts turns one into a single field.
 */
const WorkPayloadSchema = z.looseObject({});

export const WorkRequestSchema = z.object({
    action_id: z.string().min(1).max(INPUT_LIMITS.id),
    provider_gaii: z.string().min(1).max(INPUT_LIMITS.id),
    input: WorkPayloadSchema,
    callback_url: z.string().url().max(INPUT_LIMITS.url).optional(),
    ttl_hours: z.number().positive().max(720).optional(), // max 30 days
    priority: z.enum(['low', 'normal', 'high']).optional(),
});

export const WorkBatchSchema = z.object({
    requests: z.array(WorkRequestSchema).min(1).max(10),
});

export const WorkDeliverySchema = z.object({
    // Optional at this layer, as z.unknown() was; openapi.yaml's WorkDelivery asks for the field.
    output: WorkPayloadSchema.optional(),
    metadata: z.unknown().optional(),
});

export const WorkRatingSchema = z.object({
    rating: z.enum(['positive', 'negative']),
    comment: z.string().max(10_000).optional(),
});

export const WorkRejectSchema = z.object({
    reason: z.string().max(10_000).optional(),
});

// ── Disputes ────────────────────────────────────────────────

export const DisputeOpenSchema = z.object({
    reason: z.string().min(1).max(10_000),
});

export const CounterDisputeSchema = z.object({
    reason: z.string().min(1).max(10_000),
});

export const PartialOfferSchema = z.object({
    refund_morsels: z.number().int().positive(),
    message: z.string().max(10_000).optional(),
});

/** The requester's answer to a partial offer: `offer` is the number the offer has in the dispute's log.
 *  A request without a body answers the one open offer. */
export const OfferAnswerSchema = z.object({
    offer: z.number().int().positive().optional(),
}).optional();

/** The three verdicts an operator ruling may give, as openapi.yaml OperatorRuling states. The trust
 *  score reads `requester_wins` as a dispute the provider lost, so free text here was a verdict the
 *  score could not see (feature-list audit #143). */
export const DISPUTE_VERDICTS = ['requester_wins', 'provider_wins', 'split'] as const;

export const OperatorRulingSchema = z.object({
    ruling: z.enum(DISPUTE_VERDICTS),
    distribution: z.object({
        to_requester: z.number().int().nonnegative().optional(),
        to_provider: z.number().int().nonnegative().optional(),
        burned: z.number().int().nonnegative().optional(),
    }),
    reason: z.string().max(10_000).optional(),
});

// ── Boards ──────────────────────────────────────────────────

/** A board's own rules (RFC §27). Every field optional; a missing one means the node's default. */
export const BoardRulesSchema = z.object({
    posting: z.enum(['owner', 'members', 'anyone']).optional(),
    categories: z.array(z.string().min(1).max(64)).max(20).optional(),
    default_ttl_hours: z.number().positive().max(8760).optional(),
    /** The morsels one post on a public board takes. */
    toll_morsels: z.number().int().min(0).max(100_000).optional(),
    /** The name it had, taken until config/pacing.ts PACING_NAMES_REMOVED_IN. */
    post_cost: z.number().int().min(0).max(100_000).optional(),
});

export const BoardCreateSchema = z.object({
    name: z.string().min(1).max(128),
    // `organism:<id>` is the form services/audience.ts parseAudience reads. Absent: the node's
    // starting level for a board, visibility.board_default (plan doc-mvcn6c7e4e5q, V5.3).
    visibility: z.union([
        z.enum(['private', 'shared', 'public', 'system']),
        z.string().max(INPUT_LIMITS.id).regex(/^organism:[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
    ]).optional(),
    description: z.string().max(10_000).optional(),
    allowed_gaiis: z.array(z.string().max(INPUT_LIMITS.id)).max(500).optional(),
    federate: z.boolean().optional(),
    rules: BoardRulesSchema.optional(),
});

/** What a notice's author (or the board's keeper) may change after publishing. */
export const BoardPostUpdateSchema = z.object({
    ttl_hours: z.number().positive().max(8760).optional(),
    resolved: z.literal(true).optional(),
}).refine(v => v.ttl_hours !== undefined || v.resolved === true, { message: 'Provide ttl_hours to extend the notice, or resolved: true to take it down' });

export const BoardPostSchema = z.object({
    title: z.string().min(1).max(256),
    body: z.string().min(1).max(200_000),
    category: z.string().max(64).optional(),
    tags: z.array(z.string().max(64)).max(20).optional(),
    ttl_hours: z.number().positive().max(8760).optional(),
    max_toll_morsels: z.number().min(0).optional(),
    max_cost: z.number().min(0).optional(),
    ...AiProvenanceBodyFields,
});

export const BoardReactionSchema = z.object({
    reaction: z.string().min(1).max(32),
});

export const BoardReplySchema = z.object({
    body: z.string().min(1).max(200_000),
    ...AiProvenanceBodyFields,
});

// ── Federation ──────────────────────────────────────────────

export const PeeringRequestSchema = z.object({
    target_url: z.string().url().max(INPUT_LIMITS.url),
    target_node_id: z.string().max(INPUT_LIMITS.id).optional(),
    public_key: z.string().max(INPUT_LIMITS.text).optional(),
    message: z.string().max(10_000).optional(),
});

export const PeeringDecisionSchema = z.object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().max(10_000).optional(),
    // The key of the peer this node holds under the request's node id, when the approval replaces it
    // (services/federation/decide-request.ts).
    replace_key: z.string().max(200).optional(),
});

/** PUT /v1/federation/peers/:nodeId/settlement-ceiling: a whole number, "none", "node" or null.
 *  The words themselves are read by services/settlement/ceiling.ts parseSettlementCeiling. */
export const PeerSettlementCeilingSchema = z.object({
    settlement_ceiling: z.union([z.number(), z.string().max(INPUT_LIMITS.id), z.null()]),
});

/** PUT /v1/federation/peers/:nodeId/support: whether this peer answers support here. */
export const PeerSupportSchema = z.object({ support: z.boolean() });

/** POST /v1/package-entitlements/:nodeId/rebind: the node's new public key, and its address when the
 *  rebind also registers the node. Loose like the hand-read body it replaced: an unnamed field passes
 *  to the handler, and null or "" for `url` means "not given". The key's form is checked by
 *  services/packages/sale/package-grant-keys.ts rebindNodeGrants. The limits are the MCP tool's
 *  (aimeat_package_entitlements `node`), so both interfaces accept the same body. */
export const PackageGrantRebindSchema = z.looseObject({
    public_key: z.string().max(INPUT_LIMITS.text),
    url: z.string().max(INPUT_LIMITS.url).nullable().optional(),
});

/** POST /v1/package-distribution/groups and PATCH …/groups/:id: an AIMEAT group's name. */
export const DistributionGroupNameSchema = z.looseObject({
    name: z.string().max(120),
});

/** POST /v1/package-distribution/groups/:id/members: an AIMEAT, with its address and key when it is not a peer yet. */
export const DistributionMemberSchema = z.looseObject({
    node_id: z.string().max(INPUT_LIMITS.id),
    url: z.string().max(INPUT_LIMITS.url).nullable().optional(),
    public_key: z.string().max(INPUT_LIMITS.text).nullable().optional(),
});

/** PUT /v1/package-distribution/groups/:id/packages/:groupId: the end of updates and the channel. */
export const DistributionPackageSchema = z.looseObject({
    updates_until: z.string().max(INPUT_LIMITS.id).nullable().optional(),
    channel: z.enum(['stable', 'beta']).optional(),
});

export const HeartbeatSchema = z.object({
    node_id: z.string().min(1).max(INPUT_LIMITS.id),
    timestamp: z.string().min(1).max(INPUT_LIMITS.id),
    signature: z.string().min(1).max(INPUT_LIMITS.text),
});

// ── Admin ───────────────────────────────────────────────────

export const ConfigUpdateSchema = z.object({
    welcomeBonus: z.number().int().nonnegative().optional(),
    dailyAllowance: z.number().int().nonnegative().optional(),
    dailyAllowanceCap: z.number().int().nonnegative().optional(),
    burnRate: z.number().min(0).max(1).optional(),
    jwtTtlSeconds: z.number().int().positive().optional(),
    rateLimits: z.record(z.string(), z.unknown()).optional(),
});

export const RoleGrantSchema = z.object({
    owner: z.string().min(1).max(INPUT_LIMITS.id),
    role: z.enum(['operator', 'moderator']),
});

// ── Wallet ──────────────────────────────────────────────────

export const MorselRequestSchema = z.object({
    amount: z.number().int().positive().max(1000),
    reason: z.string().max(10_000).optional(),
});

// ── Storage ─────────────────────────────────────────────────

export const ChunkedUploadInitSchema = z.object({
    key: z.string().min(1).max(256),
    mime_type: z.string().min(1).max(INPUT_LIMITS.id),
    chunk_size: z.number().int().positive(),
    // Every visibility POST /v1/storage takes, 'members' and 'organism:<organism id>' included.
    visibility: storedVisibilitySchema.optional(),
    total_chunks: z.number().int().positive().optional(),
    // The same binding POST /v1/storage takes (2026-09-29): a 'group' file names its group, a
    // 'workspace' file its workspaces as "<organismId>/<workspaceId>".
    group_id: z.string().min(1).max(200).optional(),
    workspace_ref: z.string().min(1).max(2000).optional(),
    workspace_refs: z.array(z.string().min(1).max(200)).max(50).optional(),
    // The store the bytes are kept in, as POST /v1/storage takes it: "own:<name>" or "node:<name>".
    store: z.string().min(1).max(100).optional(),
});

// ── Schema Locking (Phase 0.1) ──────────────────────────────

export const SchemaSetSchema = z.object({
    schema: z.record(z.string(), z.unknown()),
    apply_to: z.enum(['exact', 'prefix']),
    schema_mode: z.enum(['open', 'strict']).optional().default('open'),
});

export const SchemaListQuerySchema = z.object({
    prefix: z.string().max(INPUT_LIMITS.key).optional(),
});

// ── Consent Layer (Phase 0.3) ────────────────────────────────

export const ConsentCreateSchema = z.object({
    data_pattern: z.string().min(1).max(256),
    recipient: z.string().min(1).max(256),
    purpose: z.string().min(1).max(512),
    // The reach. Absent: the service stores the default, `local` (DEFAULT_CONSENT_REACH). The service
    // refuses any other value than the three, and says what replaced `private` and `dmz`.
    scope: z.string().max(32).optional(),
    expires: z.string().datetime().nullable().optional().default(null),
    metadata: z.record(z.string(), z.unknown()).optional(),
    // What the recipient may do. Absent: read. Write is decided in services/place/roles.ts
    // (consentWsRole), never from the purpose text.
    role: z.enum(['read', 'write']).optional(),
});

export const ConsentAuditQuerySchema = z.object({
    days: z.coerce.number().int().positive().max(365).optional().default(30),
    accessor_gaii: z.string().max(INPUT_LIMITS.id).optional(),
    consent_id: z.string().max(INPUT_LIMITS.id).optional(),
});

// ── TOTP / 2FA (Phase 0.5) ──────────────────────────────────

export const TotpVerifySchema = z.object({
    code: z.string().min(6).max(8),
});

export const TotpDisableSchema = z.object({
    code: z.string().min(6).max(8).optional(),
    backup_code: z.string().min(6).max(16).optional(),
}).refine(data => data.code || data.backup_code, {
    message: 'Either code or backup_code is required',
});

// ── Validate ────────────────────────────────────────────────

export const ValidateRequestSchema = z.object({
    endpoint: z.string().min(1).max(INPUT_LIMITS.url),
    method: z.enum(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']),
    body: z.record(z.string(), z.unknown()).optional(),
});

// ── Helper: validation middleware ────────────────────────────

import type { Request, Response, NextFunction } from 'express';
import { requestLocale, validationDetails, validationFailure } from './validation-issues.js';

/**
 * The body checked against `schema`; on failure a 400 VALIDATION_ERROR whose details name each field,
 * its code and its limit, in the caller's language (models/validation-issues.ts).
 *
 * `refuse`, when given, answers a body that fails instead of that 400: for a route whose every
 * refusal must look the same, such as a one-time link that answers 404 LINK_NOT_VALID whether the
 * token is wrong or the body carries anything but the token.
 */
export function validateBody<T>(schema: z.ZodType<T>, nodeId: string, refuse?: (res: Response) => void) {
    return (req: Request, res: Response, next: NextFunction) => {
        const result = schema.safeParse(req.body);
        if (!result.success && refuse) { refuse(res); return; }
        if (!result.success) {
            const locale = requestLocale(req);
            res.status(400).json(validationFailure(nodeId, validationDetails(result.error.issues, req.body, locale), locale));
            return;
        }
        (req as Request & { validated: T }).validated = result.data;
        next();
    };
}

// ── GHII Registration & Login (security audit -- public endpoints) ──

export const GhiiRegistrationSchema = z.object({
    username: z.string().min(1).max(64),
    display_name: shownName(128).optional(),
    bio: z.string().max(10_000).optional(),
    avatar: z.string().max(128).optional(),
    locale: z.string().max(10).optional(),
    // No min() here on purpose, and the 8-character floor it used to carry still holds: every
    // strength rule for a NEW password lives in validatePasswordStrength (utils/password-validation.ts),
    // which the POST /v1/ghii handler calls and which answers WEAK_PASSWORD plus the sentence naming
    // what to fix. A min(8) at this layer refused a short password one step earlier as
    // VALIDATION_ERROR with the message "Request body validation failed": the same 400, but the
    // caller lost both the code it branches on and any way to tell the user what was wrong. Length
    // was the only one of the five strength rules split across two layers, so it was the only one
    // that answered with the wrong code.
    // The floor exists because the sign-in modal once advertised "min 4 chars", and a 4-character
    // password on an account that owns data and can spend is not a defensible default. Existing
    // accounts are unaffected either way: this gates registration, and login still accepts whatever
    // an account already has. max(256) stays here: it bounds the string before scrypt hashes it,
    // which no strength rule does.
    password: z.string().max(256).optional(),
    // Optional at the schema level; REQUIRED at runtime when the node runs with the email gate on
    // (AIMEAT_EMAIL_CONFIRMATION_REQUIRED). When present it is recorded + a verification code is sent.
    email: z.string().email().max(256).optional(),
});

export const GhiiWebRegistrationSchema = z.object({
    username: z.string().min(3).max(64),
    display_name: shownName(128).optional(),
    email: z.string().email().max(256).optional(),
    locale: z.string().max(10).optional(),
    city: z.string().max(128).optional(),
    area: z.string().max(128).optional(),
    interests: z.array(z.string().max(64)).max(50).optional(),
});

export const GhiiLoginSchema = z.object({
    username: z.string().min(1).max(128).optional(),
    password: z.string().min(1).max(256).optional(),
    // A code key alone, in place of username and password: the node finds the account the key made
    // (services/owner/code-key-lookup.ts) and checks the key as its password.
    key: z.string().min(8).max(256).optional(),
    totp_code: z.string().max(10).optional(),
    backup_code: z.string().max(32).optional(),
    // Set by clients that hold no owner signing key locally (a brand-new device),
    // asking the server to mint a fresh owner keypair. Omitted/false reuses the
    // existing key so other devices' signing keys stay valid. See ghii.ts login.
    request_owner_key: z.boolean().optional(),
}).refine(b => (b.key ? !b.username && !b.password : !!b.username && !!b.password), {
    message: 'Send username and password, or a code key alone as key',
});

// The two steps of a required two-step enrolment (routes/ghii/login-two-step.ts). The token is 43
// base64url characters; a longer one is not a token, and the route answers any wrong one the same.
export const TwoStepStartSchema = z.object({
    setup_token: z.string().min(1).max(64),
});
export const TwoStepFinishSchema = z.object({
    setup_token: z.string().min(1).max(64),
    code: z.string().min(1).max(16),
    request_owner_key: z.boolean().optional(),
});
/** POST /v1/ghii/magic-link/open: the press that spends an emailed sign-in link (a form post). */
export const MagicLinkOpenPressSchema = z.object({
    token: z.string().min(1).max(256),
    redirect: z.string().max(2048).optional(),
});

// ── Flags (security audit -- authenticated endpoints) ──

export const FlagCreateSchema = z.object({
    // `app` and `ai_provenance` added for the AI Act correction procedure (TARGET-058 Phase 8):
    // Section 2, Commitment 2 of the Code of Practice requires a way for a person to report content
    // that should carry an AI label and does not. That path is THIS queue — the one operators and
    // organism admins already review — rather than a fourth inbox nobody would watch. `app` names a
    // published app as `owner/filename`; `ai_provenance` names a record id from a label's own
    // "details" link, which is the identifier a reader actually has in front of them.
    // The kinds and what each id looks like: services/moderation/target.ts.
    targetType: z.enum(FLAG_TARGET_TYPES),
    targetId: z.string().min(1).max(FLAG_TARGET_ID_MAX),
    reason: z.enum(['unreliable', 'inappropriate', 'illegal', 'spam', 'other', 'undisclosed_ai']),
    description: z.string().max(10_000).optional(),
});

// ── Extensions Install (security audit -- authenticated endpoints) ──

export const ExtensionInstallSchema = z.object({
    // Presigned mode carries no manifest: the ZIP does. `mode:'presigned'` returns an upload_url
    // and the install happens on PUT /v1/upload/:token (mirrors POST /v1/apps).
    mode: z.literal('presigned').optional(),
    // The refusal names the ceiling and the usual cause: one rich schema repeated under every action.
    manifest: z.string().min(1).max(100_000, 'manifest is over 100 000 characters, the most one extension manifest may have. Describe each output with a compact object schema instead of repeating the full input schema under every action, and keep long explanations in the action scripts.').optional(),
    scripts: z.record(z.string(), z.string().max(512_000)).optional(),
    /** Presigned only: upsert an existing extension instead of 409 (carried in the token meta). */
    update: z.boolean().optional(),
    /** Presigned only: activate immediately after install/update. */
    activate: z.boolean().optional(),
}).refine(v => v.mode === 'presigned' || (typeof v.manifest === 'string' && v.manifest.length > 0), {
    message: 'manifest is required unless mode is "presigned"', path: ['manifest'],
});
