/**
 * @file memory-extended.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP memory extended tools. Provides 2 tools that extend the core memory
 *   capability: full-text search across own memory, and reading another agent's public
 *   memory entries.
 * @structure
 *   - registerMemoryExtendedTools() — registers 2 extended memory tools on an McpServer instance
 * @usage
 *   import { registerMemoryExtendedTools } from './memory-extended.js';
 *   registerMemoryExtendedTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2026-12-27 — aimeat_memory_read_public: the public memory of an extension kept from the public answers
 *     its installer and its buyers, and nobody else (consumer accounts phase 5).
 *   2026-12-26 — The tool manifest of an app that opens for some answers those people, and anybody else
 *     only with the tools for sale (services/app-rights/tools-manifest-reach.ts appRecordFor).
 *   2026-12-23 — aimeat_memory_read_public gives the record's content_risk, and a null value for a record
 *     held from this reader, as GET /v1/memory/:gaii/:key does (security review portion 41, C2).
 *   2026-12-16 — aimeat_memory_read_public answers the workspace links of an app behind an access code as
 *     absent to anyone but the app's account and an operator, as the REST read does (decision 2026-12-17).
 *   2026-12-14 — aimeat_memory_search with neither a query nor a single type answers INVALID_INPUT, as
 *     GET /v1/memory/search does, instead of a success holding an error.
 *   2026-12-14 — aimeat_memory_read_public makes the read GET /v1/memory/:gaii/:key makes
 *     (services/memory/record-read.ts readStoredRecord) and answers from its decision: the classification
 *     reader runs only for a reader admitted, so a probe of a private key no longer leaves a refusal row
 *     in the owner's classification audit log (coherence review m10, C6). The classification reader is the
 *     session's own (its scopes), as on the REST read; the tool's wording is unchanged.
 *   2026-12-11 — aimeat_memory_read_public answers a record that is not public "Memory entry not found",
 *     as for a missing key, unless GET /v1/memory/:gaii/:key would admit this agent to it
 *     (services/memory/record-read.ts readStoredRecord); "not public" told a stranger that the record
 *     exists (f-2026-11-26-public-memory-read-private-record-existence).
 *   2026-11-21 — aimeat_memory_search gives the risk read each hit's provenance id, so its writer decides
 *     whether the words are checked (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   2026-11-21 — aimeat_memory_search carries each hit's content_risk, read over the whole value, and
 *     leaves a held hit's snippet out (services/content/risk-read.ts).
 *   2026-11-14 — aimeat_memory_read_public answers the tool manifest of an app the operator hid as absent,
 *     as GET /v1/memory/:gaii/:key does (services/app-rights/tools-manifest-reach.ts; unit 2b, B12).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-16 — aimeat_memory_search calls searchMemoryRecords (services/memory-query.ts), the one
 *     search GET /v1/memory/search calls, instead of the storage primitive (QA audit D2-06).
 *   2026-10-15 — aimeat_memory_search reads storage.searchText, as GET /v1/memory/search does: word-start over the values, no longer a substring match (feature-list audit #52).
 *   2026-10-08 — aimeat_memory_search names each hit's ai_provenance_id; aimeat_memory_read_public
 *     answers with the public record's id and block, as the REST public read does (aiprov E14).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-03-21 — Initial creation: aimeat_memory_search + aimeat_memory_read_public
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-07-07 -- memory_search is size-bounded: returns a SNIPPET (~200 chars around the match)
 *     + key/meta instead of every matching entry's FULL value (which grew unbounded — workspace
 *     `.version.N` snapshots are owned by the agent GAII, so a broad query pulled the whole history).
 *     Adds a `limit` (default 50) and skips `.version.N` history by default (include_versions to keep it).
 *     Read a hit's full value with aimeat_memory_read on its exact key.
 *   v1.4.0 -- 2026-09-18 -- An empty search says what it covered and what an empty answer means. It
 *     carried the snippet hint regardless, so an agent asked for a record that did not exist kept
 *     looking in other places: eleven and twelve calls in the cold-agent baseline.
 *   v1.5.0 -- 2026-09-26 -- aimeat_memory_read_public answers a Design Book part with DESIGN_BOOK_PART,
 *     naming aimeat_designbook_get and GET /v1/designbook/:id, the one door that reads a part
 *     (utils/own-door-keys.ts), as GET /v1/memory/:gaii/:key does.
 *   v1.6.0 -- 2026-09-29 -- Both tools present values through the classification reader and the
 *     credential mask (presentMemories, TARGET-082). read_public had shown a raw value.
 *   v1.7.0 -- 2026-09-30 -- aimeat_memory_read_public answers CLASSIFIED for an organism's record whose
 *     label keeps it inside the organism, when the agent's owner is not a member (TARGET-082 review,
 *     item 1, services/classification/group-shares-classification.ts).
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toolError } from './tool-error.js';
import { isVersionKey, searchHitShape, matchesType } from '../services/memory/search-shape.js';
import { ownDoorRefusal } from '../utils/own-door-keys.js';
import { presentMemories } from '../services/classification/present-memory.js';
import { readerForAgent } from '../services/classification/reader.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { readProvenance } from '../services/ai/provenance-result.js';
import { searchMemoryRecords } from '../services/memory/query.js';
import { appRecordFor } from '../services/app-rights/tools-manifest-reach.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { recordsForReader, riskForRead, withRisk } from '../services/content/risk-read.js';
import { contentRiskTextOf } from '../services/content/risk-intake.js';
import { ownerGhiiOf } from '../utils/gaii.js';
import { readStoredRecord } from '../services/memory/record-read.js';
import { withheldMemoryOpenTo } from '../services/extension/withheld.js';

export function registerMemoryExtendedTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's caller (register-all.ts); without one, an agent of its own account with no words. */
    sessionCaller?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    // ── Tool 1: aimeat_memory_search ──
    // Returns a SNIPPET per hit, not the full value — memory values can be large (a workspace document,
    // a whole record set), and a broad query used to pull every match in full, including the agent's own
    // `.version.N` workspace snapshots (owned by the agent GAII), blowing past a sane MCP payload. So:
    // cap the count (`limit`, default 50), skip version history unless asked, and hand back a short
    // window around the match. The agent reads a specific hit's full value via aimeat_memory_read(key).
    // The snippet window and the version-key test moved to services/memory/search-shape.ts on
    // 2026-09-06. They were closures here, which is why GET /v1/memory/search could not answer this
    // way and both connector doors returned whole records instead — the same tool name meaning two
    // different searches (review item 6.4). One shape, one place, every door.

    mcp.registerTool(
        'aimeat_memory_search',
        {
            description: descriptionFor('aimeat_memory_search'),
            inputSchema: zodShapeFor('aimeat_memory_search'),
            annotations: annotationsFor('aimeat_memory_search'),
        },
        async ({ query, type, visibility, limit, include_versions }) => {
            const cap = Math.max(1, Math.min(limit ?? 50, 200));
            const wantedTypes = type ? type.split(',').map(t => t.trim()).filter(Boolean) : [];
            // `query` is optional when a type is given: "every Person record I have" is a real
            // question with no text in it. The type string becomes the query, because `@type` is
            // indexed like any other scalar in the value; matchesType then makes the answer exact.
            const effectiveQuery = (query ?? '').trim() || (wantedTypes.length === 1 ? wantedTypes[0] : '');
            if (!effectiveQuery) {
                // A refusal, as GET /v1/memory/search answers it (INVALID_INPUT); it was a success whose
                // text held an error (CLI ↔ MCP parity run, 2026-12-14).
                return { ...toolError('INVALID_INPUT', wantedTypes.length > 1
                    ? 'Give a query as well: searching several types at once needs something to search for.'
                    : 'Give a query, or a single type to list.') };
            }
            // Pull a bounded candidate set from storage (safety net over a pathological store), then drop
            // version history in-tool and cap to `cap` non-version hits.
            // The search GET /v1/memory/search runs for an agent session (services/memory/query.ts):
            // the word-start match over the indexed values, this agent's own records.
            const candidates = await searchMemoryRecords({ storage, config }, {
                ownerScopeOf: null, gaii: agentGaii, q: effectiveQuery, visibility, limit: cap * 4,
            });
            // Typed against the stored value, then presented: the classification reader plus the
            // credential mask (TARGET-082). A hit this agent may not see is not in the answer.
            const typed = await presentMemories(readerForAgent({ storage, config }, agentGaii),
                wantedTypes.length ? candidates.filter(r => matchesType(r.value, wantedTypes)) : candidates);
            const hits = (include_versions ? typed : typed.filter(r => !isVersionKey(r.key))).slice(0, cap);
            const q = effectiveQuery;
            // Each hit says whether its record carries risk marks, read over the whole value; a held
            // hit's snippet is left out (services/content/risk-read.ts).
            const reader = sessionCaller ? sessionCaller() : { inPerson: false, ownerGhii: ownerGhiiOf(agentGaii), principal: agentGaii };
            const rr = await riskForRead({ storage, config }, reader, hits.map(r => ({ subject: { kind: 'memory' as const, owner: r.ownerGaii, key: r.key }, text: contentRiskTextOf(r.value), provenanceId: r.aiProvenanceId })));
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
                        query: q,
                        total: hits.length,
                        truncated: (include_versions ? typed.length : typed.filter(r => !isVersionKey(r.key)).length) > hits.length,
                        // Each hit names its provenance record, as GET /v1/memory/search does (aiprov E14).
                        hits: hits.map((r, i) => withRisk({ ...searchHitShape(r, q), ai_provenance_id: r.aiProvenanceId ?? null } as Record<string, unknown>, rr.items[i] ?? null, ['snippet'])),
                        // An empty answer has to say what it covered, or the agent goes looking
                        // for the place it did not search. The cold-agent baseline of 2026-09-18:
                        // asked for a record that did not exist, the agent took eleven and twelve
                        // calls (list, read, capabilities, discover) to dare say so.
                        hint: hits.length > 0
                            ? 'Snippets only. Read a full value with aimeat_memory_read(key).'
                            : `Nothing matches "${q}". This searched the keys and values of every record you hold as this agent. It does not cover what the person or their other agents hold: aimeat_memory_list with owner_scope: true lists those, and its \`prefix\` narrows by key. When that shows nothing either, the record does not exist, and saying so to the person is the answer.`,
                    }),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_memory_read_public ──
    mcp.registerTool(
        'aimeat_memory_read_public',
        {
            description: descriptionFor('aimeat_memory_read_public'),
            inputSchema: zodShapeFor('aimeat_memory_read_public'),
            annotations: annotationsFor('aimeat_memory_read_public'),
        },
        async ({ gaii, key }) => {
            // ONE CAPABILITY, ONE DOOR: a Design Book part is read through the Design Book, which
            // benches a component again before it hands one out (utils/own-door-keys.ts).
            const ownDoor = ownDoorRefusal(gaii, key, config.nodeId);
            if (ownDoor) return toolError(ownDoor.code, ownDoor.message);

            const found = await storage.getMemory(gaii, key);
            // The records of an app that does not open for this session answer as on GET
            // /v1/memory/:gaii/:key: absent, or with the tools for sale (services/app-rights/tools-manifest-reach.ts).
            const session = sessionCaller ? sessionCaller() : agentSessionCaller(agentGaii, '', [], config.nodeId, storage);
            const stored = found && await appRecordFor(storage, config, found, { owner: session.owner, auth: session.auth });
            const notFound = { content: [{ type: 'text' as const, text: 'Memory entry not found' }], isError: true };
            if (!stored) return notFound;

            // The read GET /v1/memory/:gaii/:key makes (services/memory/record-read.ts), asked with this
            // session's caller: who may read it first, then whether an organism's record may leave the
            // organism, and the classification reader with the credential mask last, only for a reader
            // admitted. Until 2026-12-14 this tool ran the classification reader on every stored record
            // before deciding, so a stranger's probe of a private key left a refusal row in the owner's
            // classification audit log, which the REST read never writes (coherence review m10, C6).
            const decision = await readStoredRecord({ storage, config }, {
                auth: session.auth, accessorGaii: session.principal, hasReadWord: () => session.has('memory:read'),
                withheldOpen: owner => withheldMemoryOpenTo({ storage, config }, owner, session.principal, session.auth),
            }, stored);

            if (stored.visibility !== 'public') {
                // A record this agent could not read on GET /v1/memory/:gaii/:key either answers as a
                // missing one: "not public" for a record that exists and "not found" for one that does
                // not told a stranger which keys an account holds
                // (f-2026-11-26-public-memory-read-private-record-existence).
                const knownToReader = decision.ok || decision.refusal !== 'miss';
                return {
                    content: [{ type: 'text' as const, text: knownToReader ? 'Access denied: entry is not public' : 'Memory entry not found' }],
                    isError: true,
                };
            }

            // An organism's record reaches an agent whose owner is not a member of that organism only
            // when its classification lets it leave (TARGET-082 review, item 1), as on
            // GET /v1/memory/:gaii/:key.
            if (!decision.ok && decision.refusal === 'kept_inside') {
                return toolError('CLASSIFIED', `This record belongs to an organism your owner is not a member of, and it is ${decision.reason}, so it is not given out as a public record (label ${decision.label}).`);
            }
            // A record the classification reader hides answers as an absent one.
            if (!decision.ok) return notFound;
            const record = decision.record;
            const { records: [asked], warning } = await recordsForReader({ storage, config }, session, [record]);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(warning ? { content_risk_warning: warning } : {}),
                        key: record.key,
                        value: asked!.value,
                        ...(asked!.risk ? { content_risk: asked!.risk } : {}),
                        visibility: record.visibility,
                        tags: record.tags,
                        owner_gaii: record.ownerGaii,
                        created_at: record.createdAt,
                        updated_at: record.updatedAt,
                        // The public record of how this was made, as GET /v1/memory/:gaii/:key serves
                        // it: the item is public, so its record resolves for anyone (aiprov E14).
                        ai_provenance_id: record.aiProvenanceId ?? null,
                        ...(await readProvenance(storage, config, record.aiProvenanceId)),
                    }),
                }],
            };
        },
    );
}
