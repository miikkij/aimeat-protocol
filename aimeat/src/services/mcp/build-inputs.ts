/**
 * @file src/services/mcp/build-inputs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The values an MCP server reads from storage when it is built: the owner's
 *   proactive guidance (services/mcp/proactive-mode.ts), the node that answers support here
 *   (resolveSupportRoute in services/message/alias.ts, over the stored peer rows) and the owner's
 *   context index (services/context/index-line.ts). All go into the instructions.
 *
 *   CACHED FOR THE 2026-07-28 CODE PATH ONLY. A 2025 session builds its server once, at `initialize`,
 *   and reads both fresh, as it always did. A 2026-07-28 request builds a server per request, so it
 *   reads them through a short cache: per owner for the guidance, node-wide for the support route
 *   (decision 2026-10-20, MCP migration plan item 5). A changed setting reaches a modern client within
 *   BUILD_INPUTS_TTL_MS.
 *
 *   NEVER FAILS A BUILD. proactiveGuidance() answers null on any trouble, and an unreadable peer list
 *   means the instructions say what they always said.
 * @structure readBuildInputs(storage, config, owner, cached) · BUILD_INPUTS_TTL_MS · clearBuildInputs()
 * @version-history
 *   2026-12-23 — The rules the person approved for every AI they use (services/learned-rules/index-line.ts),
 *     read with the contexts and in the same cached value.
 *   2026-12-13 — The reader carries whether the agent reads as the owner (`readsAll`), and the context
 *     index and the situation paragraph ask the read rule for the agent by its identity (security
 *     review 2026-12-13, C7).
 *   v1.3.0 — 2026-11-27 — A person who has a situation picture gets its paragraph before the
 *     contexts (services/situation/index-line.ts), in the same cached value.
 *   v1.2.0 — 2026-11-14 — The teams the owner is in follow the contexts (services/team/index-line.ts),
 *     in the same cached value, so a member's AI knows its teams on the first turn.
 *   v1.1.0 — 2026-11-08 — The owner's context index, for a session that reads memory, cached per
 *     owner and reader kind on the 2026-07-28 path like the guidance.
 *   v1.0.0 — 2026-10-20 — Moved out of createMcpServer (mcp/index.ts), plus the cache for the
 *     2026-07-28 path (MCP SDK v2 migration step 5).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { proactiveGuidance } from './proactive-mode.js';
import { resolveSupportRoute } from '../message-record/support-route.js';
import { contextIndexLine } from '../context/index-line.js';
import { teamIndexLine } from '../team/index-line.js';
import { situationIndexLine } from '../situation/index-line.js';
import { learnedRulesLine } from '../learned-rules/index-line.js';
import type { ContentReader } from '../classification/reader.js';
import type { SameOwnerReader } from '../owner-scope/scope-read.js';

export interface BuildInputs { guidance: string | null; supportAnsweredBy: string | null; contexts: string | null; rules: string | null }

/** What the instructions say of the person: their approved rules, and their contexts and teams. */
interface PersonLines { rules: string | null; contexts: string | null }

/**
 * Who is connecting, for the context index: `readsMemory` is false for a session whose scopes
 * hold no memory:read, which then gets no index (it could open none of them); `agentSession`
 * hides the contexts the owner keeps private from an agent.
 */
export interface BuildReader {
    readsMemory: boolean;
    agentSession: boolean;
    /** The connecting principal, whose classification reader filters the index (one cache entry each). */
    identity?: string;
    /** That principal's classification reader (services/classification/reader.ts). */
    content?: ContentReader;
    /** An agent that reads its owner's memory as the owner does (memory:read-as-owner, readsAsOwner). */
    readsAll?: boolean;
}

/** The reader the two index lines ask the visibility rule for (services/owner-scope/scope-read.ts sameOwnerReaderView). */
function sameOwnerReaderOf(reader: BuildReader): SameOwnerReader {
    if (!reader.agentSession) return false;
    return reader.identity ? { principal: reader.identity, readsAll: reader.readsAll === true } : true;
}

// process-local: a second process builds its own index for a connecting session, from the same
// storage, at most BUILD_INPUTS_TTL_MS apart; nothing is lost, as with guidanceByOwner.
const contextsByReader = new Map<string, { at: number; value: PersonLines }>();

/**
 * The owner's approved rules, and as one block their contexts, then the teams they are in. The rules go
 * to every agent of theirs, as the owner's directives do; the rest to a session that reads memory.
 */
async function personLines(storage: Storage, config: AimeatConfig, owner: string, reader: BuildReader, now: number): Promise<PersonLines> {
    const rules = await learnedRulesLine(storage, config, owner, reader.identity);
    if (!reader.readsMemory) return { rules, contexts: null };
    const [situation, contexts, teams] = await Promise.all([
        situationIndexLine(storage, config, owner, sameOwnerReaderOf(reader), reader.content),
        contextIndexLine(storage, config, owner, sameOwnerReaderOf(reader), now, reader.content),
        teamIndexLine(storage, owner, reader.identity),
    ]);
    // The picture first: it is one short paragraph, and a client that cuts the instructions keeps it.
    return { rules, contexts: [situation, contexts, teams].filter(Boolean).join('\n\n') || null };
}

async function readPersonLines(storage: Storage, config: AimeatConfig, owner: string | undefined, reader: BuildReader, cached: boolean, now: number): Promise<PersonLines> {
    if (!owner) return { rules: null, contexts: null };
    if (!cached) return personLines(storage, config, owner, reader, now);
    // Per principal, because each has its own classification reader and its own scopes.
    const k = `${owner}\u0000${reader.identity ?? ''}\u0000${reader.agentSession ? 'a' : 'o'}${reader.readsAll ? '+' : ''}${reader.readsMemory ? 'm' : ''}`;
    const hit = contextsByReader.get(k);
    if (hit && now - hit.at < BUILD_INPUTS_TTL_MS) return hit.value;
    const value = await personLines(storage, config, owner, reader, now);
    contextsByReader.set(k, { at: now, value });
    if (contextsByReader.size > 10_000) {
        for (const [key, v] of contextsByReader) if (now - v.at >= BUILD_INPUTS_TTL_MS) contextsByReader.delete(key);
    }
    return value;
}

/** How long a modern request reuses the two values. */
export const BUILD_INPUTS_TTL_MS = 30_000;

const guidanceByOwner = new Map<string, { at: number; value: string | null }>();
let supportRoute: { at: number; value: string | null } | undefined;

async function readSupportAnsweredBy(storage: Storage): Promise<string | null> {
    // Through the SAME resolver the send path uses, so the sentence an agent is told and the address
    // its message actually takes cannot disagree.
    return storage.listFederationPeers()
        .then(rows => {
            const route = resolveSupportRoute(rows);
            return route.kind === 'upstream' ? route.nodeId : null;
        })
        .catch(err => { logger.warn('mcp: support routing unread, instructions unchanged', { error: String(err) }); return null; });
}

/** The guidance and the support route for one build; `cached` for the 2026-07-28 path. */
export async function readBuildInputs(storage: Storage, config: AimeatConfig, owner: string | undefined, cached: boolean, now = Date.now(), reader: BuildReader = { readsMemory: false, agentSession: true }): Promise<BuildInputs> {
    const person = await readPersonLines(storage, config, owner, reader, cached, now);
    if (!cached) {
        return { guidance: await proactiveGuidance(storage, config, owner), supportAnsweredBy: await readSupportAnsweredBy(storage), ...person };
    }
    let guidance: string | null;
    const hit = owner ? guidanceByOwner.get(owner) : undefined;
    if (hit && now - hit.at < BUILD_INPUTS_TTL_MS) {
        guidance = hit.value;
    } else {
        guidance = await proactiveGuidance(storage, config, owner);
        if (owner) {
            guidanceByOwner.set(owner, { at: now, value: guidance });
            // Bounded: an entry older than the TTL is worth nothing.
            if (guidanceByOwner.size > 10_000) {
                for (const [k, v] of guidanceByOwner) if (now - v.at >= BUILD_INPUTS_TTL_MS) guidanceByOwner.delete(k);
            }
        }
    }
    if (!supportRoute || now - supportRoute.at >= BUILD_INPUTS_TTL_MS) {
        supportRoute = { at: now, value: await readSupportAnsweredBy(storage) };
    }
    return { guidance, supportAnsweredBy: supportRoute.value, ...person };
}

/** Forget every cached value (tests). */
export function clearBuildInputs(): void {
    guidanceByOwner.clear();
    contextsByReader.clear();
    supportRoute = undefined;
}
