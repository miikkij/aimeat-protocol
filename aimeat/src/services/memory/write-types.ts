/**
 * @file src/services/memory/write-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The contract of services/memory/write.ts: what a caller supplies for a memory write
 *   (MemoryWriteFanout, MemoryWriteCaller, MemoryWriteInput) and what it gets back (MemoryWriteResult,
 *   MemoryWriteWarning, AfterMemoryWriteReport). Moved out of memory-write.ts unchanged, which
 *   re-exports every name, so the service file stays under the line limit.
 * @structure MemoryWriteFanout · MemoryWriteCaller · MemoryWriteInput · ExchangeReconcileReport ·
 *   MemoryWriteWarning · AfterMemoryWriteReport · MemoryWriteResult
 * @usage import type { MemoryWriteCaller, MemoryWriteResult } from './write.js';
 * @version-history
 *   2026-12-30 — MemoryWriteWarning code NOT_IN_WORKSPACE (services/place/workspace-share-warning.ts).
 *   2026-12-27 — MemoryWriteInput.tagLimit: the tags of a request have the limit of a write.
 *   2026-12-26 — The refusal codes TEAM_APPROVAL_REQUIRED and TEAM_APPROVAL_DECLINED (services/team-record/gate-hold.ts).
 *   2026-12-26 — The refusal codes VALIDATION_ERROR (a lifetime) , ODPS_ADDRESS_NOT_WEB (an EXCHANGE listing) and
 *     INVALID_OFFERS (an offer's signal), and `restoring`.
 *   2026-12-23 — The refusal code CONTENT_HELD: a held item given back without its words (services/content-risk/risk-echo.ts).
 *   2026-12-23 — The refusal codes SECRET_IN_CHOICE and UNSAFE_CHOICE of a crew's model choice (security review portion 31, D5).
 *   2026-12-23 — MemoryWriteInput.declaredProvenanceIdFromNode and provenanceOfCopy (security review portion 38).
 *   2026-12-17 — The refusal code SCHEMA_PATTERN_UNSAFE: an app tool manifest whose inputSchema holds a
 *     pattern that can take exponential time (secaudit 2026-12, portion 25, F-266b9b6454).
 *   2026-12-14 — MemoryWriteInput.writtenByApp: the app mark of bytes another writer made, for an
 *     approved held change of a public record (F-e3bb6cd709).
 *   2026-12-13 — The refusal code OPERATOR_REVIEW_LIMIT: a knowledge package manifest wider than the
 *     operator's delist or restrict allows (security review 2026-12-13, F-13edda7f8b).
 *   2026-12-13 — `held` on a write whose new content for a public record waits for the owner, and the
 *     refusal codes TOO_MANY_REQUESTS and TOO_MANY_ITEMS (services/publish-requests/public-update.ts).
 *   2026-11-26 — The refusal code OPERATOR_SERVICE_PREFIX (services/operator-services/write-fence.ts).
 *   2026-11-21 — The refusal code PERSON_DECIDES (services/app-tools-record/decision-binding.ts).
 *   2026-11-21 — MemoryWriteWarning code APP_READS_OWNER_NAMESPACE (services/memory/internal/write-shadow.ts).
 *   2026-11-04 — Moved verbatim from services/memory-write.ts (codebase analysis 2026-11-03, item C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { provenanceForWrite } from '../ai-provenance/provenance.js';
import type { reconcileAfterSourceWrite } from '../exchange/projection.js';
import type { publishRequestedBody } from '../publish-requests/ask.js';

/** What a caller must supply for the fan-out that a memory write sets off. */
export interface MemoryWriteFanout {
    storage: Storage;
    config: AimeatConfig;
    /** Known peers, for the replication queue. Absent on a node with no federation. */
    peers?: Map<string, unknown>;
    /** MCP resource notifications, when the door has them. */
    emitResourceUpdated?: (gaii: string, uri: string) => void;
    emitResourceListChanged?: (gaii: string) => void;
    /** The directory refresh, for the two profile keys it watches. */
    onDirectoryChange?: () => void;
    /** The node's counters. */
    stats?: { increment: (metric: string) => void };
    /** True when the write came from an agent session, for the activation marker. */
    fromAgent?: boolean;
    /** The owner behind the session, needed only when fromAgent. */
    ownerName?: string;
}

/** Who is writing, in the terms every surface can supply. */
export interface MemoryWriteCaller {
    /** The principal that WROTE this. Provenance names this, never the namespace it lands in. */
    principal: string;
    /** Namespace the record lands in, already resolved through services/record/write-target.ts. */
    targetGaii: string;
    /** Scopes on the session. An owner or operator role passes without one, as requireScope does. */
    scopes: string[];
    roles: string[];
    /** A federated session: minted with the owner role and a scope list the receiving node chose. */
    federated?: boolean;
    /** `owner/filename` of an app grant, so a publish request names the app that asked. */
    app?: string;
}

export interface MemoryWriteInput {
    key: string;
    value: unknown;
    visibility: MemoryRecord['visibility'];
    tags?: string[];
    /** The tags come from a request: a new list over the limit of a write is refused, and the tags the record has are accepted (utils/memory-tags.ts). */
    tagLimit?: true;
    ttlHours?: number | null;
    groupId?: string;
    /** Already normalized by the caller through utils/workspace-ref.js — a single string. */
    workspaceRef?: string;
    /** Optimistic lock. When set and it does not match the stored version, the write is refused. */
    expectedVersion?: number;
    declaredProvenanceId?: string;
    /** `declaredProvenanceId` was named by the node's own code: the record the item already keeps, or the
     *  AI call whose answer this write stores. Never set from a request (services/ai-provenance/provenance-rights.ts). */
    declaredProvenanceIdFromNode?: boolean;
    declaredProvenance?: Parameters<typeof provenanceForWrite>[1]['declared'];
    /**
     * This write stores a copy of another record, and this is what a copy says about AI
     * (services/ai/provenance-copy.ts provenanceForCopy): the id it answered, or none when the source
     * says nothing. The caller is then not stamped as the writer of what it copied. Never set from a request.
     */
    provenanceOfCopy?: { id?: string };
    /**
     * The value is the stored one and only metadata changes (a visibility or tag edit through
     * PUT /v1/memory/:key). No new provenance statement is made about bytes that already have one:
     * the record keeps `keptProvenanceId`, the id it carried.
     */
    valueUnchanged?: boolean;
    keptProvenanceId?: string;
    /**
     * The app mark the written value carries (MemoryRecord.writtenByApp), null for none, when the
     * bytes were written by someone other than this caller: an approved held change of a public
     * record is written as the owner and keeps the mark of the app that wrote it
     * (publish-decisions/internal/apply-public-update.ts). Left out, the caller's own app marks it, and a
     * `valueUnchanged` write keeps the record's mark.
     */
    writtenByApp?: string | null;
    /**
     * The record comes from what a node stored: a backup, an agent's bundle, a held change that was
     * checked when it was written. A limit on a new lifetime, ODPS address or signal is not asked of it.
     * Set by the node's own code, never from a request.
     */
    restoring?: boolean;
    /** Which road this came down, for the provenance record: 'mcp.memory_write', 'rest.memory' … */
    pipeline: string;
    /**
     * Skip the shadowing check when the caller already knows the write lands in the owner's own
     * namespace. Only a shortcut: the check reads the TARGET namespace and never runs for an owner
     * GHII anyway, so a door that is not sure leaves this unset rather than guessing true.
     */
    ownerScoped?: boolean;
    /**
     * The permission that authorises THIS write, when it is not `memory:write`.
     *
     * Some capabilities are a memory record underneath but have their own permission word at their
     * own door: a seller's PSP configuration and an app's tool manifest are gated on `commerce:sell`
     * and nothing else. Those tools used to call storage.setMemory directly, which is how they came
     * to skip the archive guard, the value-size ceiling, the key ceiling and the byte quota
     * — the whole reason this service exists. Naming the governing scope here lets
     * them come in through the front door without being told to hold a permission their owner never
     * granted them, and without a second implementation to keep in step.
     */
    authorisingScope?: string;
    /**
     * Ask the node's publish gate when this write makes the record public (services/publishing/publish-gate.ts,
     * plan doc-mvcn6c7e4e5q V4.4). The generic memory doors set it: POST, PUT and PATCH /v1/memory and
     * aimeat_memory_write. A door whose record is public BY DESIGN leaves it unset: an agent's offers
     * document on the exchange market (decision 11.6), the node's own pitfall knowledge base.
     */
    gatePublic?: boolean;
    /** Start nothing else: no Tracked Response, connector push, workflow trigger, ecosystem push or recipe (an AI job's answer). */
    noTriggers?: boolean;
}

/**
 * What the EXCHANGE projection reports about a write to one of its listing sources (an app-tool
 * manifest, an agent's offers document): what listed and what was skipped, and why. Its shape
 * belongs to services/exchange/projection.ts; this file only carries it out of the write, so the
 * type follows whatever that function returns and is `never` while it returns nothing.
 */
export type ExchangeReconcileReport =
    Exclude<Awaited<ReturnType<typeof reconcileAfterSourceWrite>>, void | undefined | null>;

/** A warning a successful write carries: the record was stored, and something about it needs a person. */
export interface MemoryWriteWarning {
    // PUBLISH_NOT_ASKED: stored at the level it had, and the request to make it public could not be
    // filed (too many already wait for the owner). PUBLIC_IS_SIGNED_IN_HERE: asked public on a node
    // that shows its content to signed-in accounts only, stored at 'members' (closed-node-level.ts).
    // GROUP_NOT_NAMED: a row an older node stored at 'group' with no group, rewritten without naming one.
    // APP_READS_OWNER_NAMESPACE: an agent's write landed in its own namespace under a key prefix one of
    // the owner's apps keeps in the owner's memory (services/data-map-record/declared-key-prefixes.ts).
    // NOT_IN_WORKSPACE: shared with a workspace the writer's account cannot read (place/workspace-share-warning.ts).
    code: 'SHADOWED_BY_OWNER_COPY' | 'APP_READS_OWNER_NAMESPACE' | 'PUBLISH_NOT_ASKED' | 'PUBLIC_IS_SIGNED_IN_HERE' | 'GROUP_NOT_NAMED' | 'NOT_IN_WORKSPACE';
    message: string;
    [detail: string]: unknown;
}

/** What everything a write sets off has to say back to the door that made the write. */
export interface AfterMemoryWriteReport {
    exchange?: ExchangeReconcileReport;
}

export type MemoryWriteResult =
    | {
        ok: true;
        record: MemoryRecord;
        /** Set when the OWNER already holds this key and this copy lands in an agent namespace, so
         *  owner-scope reads will resolve to theirs and this one is invisible. A warning, not a
         *  refusal: writing your own copy is legitimate, it just does not update somebody else's. */
        shadowedBy: string | null;
        /** Every warning above in one list, worded once, for a door to hand back as it is. */
        warnings: MemoryWriteWarning[];
        /** The EXCHANGE projection's report, when this key is a listing source and it made one. */
        exchange?: ExchangeReconcileReport;
        /**
         * The write asked to make the record public and the caller may not do that alone: the record
         * is stored at the level it had, and this is the request the owner answers. A door answers 202.
         */
        publishRequest?: ReturnType<typeof publishRequestedBody>;
        /**
         * The record was public already and the write's new content waits for the owner in the
         * writer's grouped request (`publishRequest`); `record` is the public record as it stays.
         */
        held?: true;
    }
    | {
        ok: false;
        status: number;
        code: 'SCOPE_DENIED' | 'SCHEMA_VALIDATION_FAILED' | 'VERSION_CONFLICT'
            // The writer's grouped request for changes to public records could not take this one
            // (services/publish-requests/public-update.ts): the owner's list or the request is full.
            | 'TOO_MANY_REQUESTS' | 'TOO_MANY_ITEMS'
            | 'ACCESS_DENIED' | 'ARCHIVED' | 'QUOTA_EXCEEDED'
            // From the organism namespace rule, which answers with the same codes the HTTP door
            // has always sent for these three cases.
            | 'AUTH_REQUIRED' | 'NOT_FOUND' | 'CONSENT_REQUIRED'
            // A workspace record whose space the workspace manifest does not declare.
            | 'UNDECLARED_SPACE'
            // An item held from the writer, written back without its words (services/content-risk/risk-echo.ts).
            | 'CONTENT_HELD'
            // A record that holds a credential, written through a door that does not own it.
            | 'SECRET_RECORD'
            // A key only the node itself writes (utils/reserved-keys.ts SERVER_WRITTEN_KEYS).
            | 'RESERVED_KEY'
            // An `agents.` key that carries an identity where the agent's name belongs.
            | 'AGENT_KEY_NOT_A_NAME'
            // An app tool manifest that binds an action marked `decision: person` (app-tools-record/decision-binding.ts).
            | 'PERSON_DECIDES'
            // A crew's model choice that holds a key, or sends one to an address it may not (crews-record/llm-guard.ts).
            | 'SECRET_IN_CHOICE' | 'UNSAFE_CHOICE'
            // A lifetime that would delete the record at once, or is not a number (utils/memory-lifetime.ts).
            | 'VALIDATION_ERROR'
            // An EXCHANGE listing source whose changed text would break an ODPS length cap, or whose new
            // address is not http or https.
            | 'ODPS_FIELD_TOO_LONG' | 'ODPS_ADDRESS_NOT_WEB'
            // An agent's offers with a new signal over SIGNAL_LIMITS (utils/signal-limits.ts).
            | 'INVALID_OFFERS'
            // The same source carrying the old morsel price, or a knowledge package manifest with
            // sharing.morsel_price.
            | 'MORSEL_PRICE_REMOVED'
            // An app tool manifest whose tool's inputSchema holds a pattern with a shape that can take
            // exponential time (utils/schema-pattern.ts, legacy-pacing-write.ts).
            | 'SCHEMA_PATTERN_UNSAFE'
            // The same manifest with an inputSchema whose definitions name each other so often that it is
            // too large written out (utils/schema-cost.ts).
            | 'SCHEMA_TOO_BRANCHED'
            // A knowledge package manifest whose sharing.toll_morsels is not a number of at least 0.
            | 'INVALID_INPUT'
            // A write of an agent's live crew definition that changes its browser site list, not by
            // the owner in person (QA audit F07b-02).
            | 'OWNER_APPROVES_SITES'
            // A knowledge package manifest whose audience is wider than the operator's standing delist
            // or restrict of the package allows (services/knowledge-record/review-reach.ts).
            | 'OPERATOR_REVIEW_LIMIT'
            // An agent's write the organism's or the workspace's agent policy holds for a person
            // (services/place/agent-policy.ts), or one a person declined today.
            | 'AGENT_APPROVAL_REQUIRED' | 'AGENT_APPROVAL_DECLINED' | 'PLACE_AGENTS_STOPPED'
            // A team's record that would turn its approval gate off, by anything but a person in person:
            // it waits for a lead, or a lead declined it today (services/team-record/gate-hold.ts).
            | 'TEAM_APPROVAL_REQUIRED' | 'TEAM_APPROVAL_DECLINED'
            // visibility 'organism:<id>' naming an organism the writer's account is not an active
            // member of (services/place/visibility.ts).
            | 'NOT_ORGANISM_MEMBER'
            // Making it public, by a caller with nobody on this node to ask (services/publishing/publish-gate.ts).
            | 'PUBLISH_NOT_ALLOWED'
            // A level wider than the record's label allows (services/classification/audience-cap.ts).
            | 'LABEL_CAPS_AUDIENCE'
            // An operator service's agent outside its entry's write prefixes (services/operator-services/write-fence.ts).
            | 'OPERATOR_SERVICE_PREFIX';
        message: string;
        details?: unknown;
    };
