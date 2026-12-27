/**
 * @file service-summary.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Computes a compact summary of all federated items on this node.
 *   Used by the network directory system to detect when a peer's services change
 *   and to serve the full summary on request.
 * @structure
 *   - ServiceSummaryAction   — action entry in summary
 *   - ServiceSummaryAgent    — agent entry in summary
 *   - ServiceSummaryBoard    — board entry in summary
 *   - ServiceSummaryCsm      — CSM entry in summary
 *   - ServiceSummary          — full node service summary
 *   - computeServiceSummary() — fetches federated items from storage
 *   - computeSummaryHash()    — SHA-256 over sorted entry identifiers
 *   - readServiceSummary()    — another node's summary, checked before it is kept
 * @usage
 *   import { computeServiceSummary, computeSummaryHash } from '../utils/service-summary.js';
 * @version-history
 *   2026-12-27 — The summary leaves out what the node withholds (consumer accounts phase 5).
 *   2026-12-25 — The code that added the 3.x `price` mirror to this node's own summary is gone.
 *   2026-12-23 — readServiceSummary: a peer's summary with a wrong shape loses its own entries only
 *     (security review portion 48).
 *   2026-11-08 — A federable CSM is in the summary only when it is public (secaudit2026nov08 round 14).
 *   v1.1.0 — 2026-10-11 — An action entry carries tollMorsels, its pacing amount per use; `price` is a
 *     deprecated mirror until 4.0.0 (a morsel is pacing, not a price).
 *   v1.0.0 — 2026-05-20 — Initial implementation for Federation Mesh Phase 2
 */

import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { publicBoards } from '../services/catalogue/catalogue-read.js';
import { withoutWithheld, standingActions, standingAgents } from '../storage/withheld.js';

export interface ServiceSummaryAction {
    id: string;
    displayName: string;
    category?: string;
    providerGaii: string;
    /** The action's pacing amount per use, in morsels. A morsel is pacing, not a price. */
    tollMorsels: number;
    /** The same amount as a 3.x peer names it, kept as that peer sent it. This node sends none. */
    price?: number;
}

export interface ServiceSummaryAgent {
    gaii: string;
    displayName?: string;
    trust_score: number;
}

export interface ServiceSummaryBoard {
    id: string;
    name: string;
    description?: string;
    post_count: number;
}

export interface ServiceSummaryCsm {
    name: string;
    serviceType: string;
}

export interface ServiceSummary {
    node_id: string;
    summary_hash: string;
    actions: ServiceSummaryAction[];
    agents: ServiceSummaryAgent[];
    boards: ServiceSummaryBoard[];
    csms: ServiceSummaryCsm[];
    knowledge: unknown[];
    memory_keys: unknown[];
    files: unknown[];
    computed_at: string;
}

/**
 * Compute a compact summary of all federated items on this node.
 * Fetches actions, agents, boards, and CSMs from storage, filters for
 * items marked with `federate === true`, and builds a summary with a hash.
 *
 * Files are excluded because there is no global list-all-files method
 * (files are per-owner).
 */
export async function computeServiceSummary(
    config: AimeatConfig,
    storage: Storage,
): Promise<ServiceSummary> {
    // Fetch all items and filter for federated ones, without what the node withholds from everyone
    const [allActions, allAgents, allBoards, allCsms] = await Promise.all([
        storage.listActions().then(standingActions),
        storage.listAgents().then(standingAgents),
        storage.listBoards().then(publicBoards),
        storage.listCsms().then(all => withoutWithheld(all, c => c.registeredBy)),
    ]);

    const actions: ServiceSummaryAction[] = allActions
        .filter(a => a.federate === true)
        .map(a => ({
            id: a.id,
            displayName: a.displayName,
            category: a.category,
            providerGaii: a.providerGaii,
            tollMorsels: a.pricing.tollMorsels,
        }));

    const agents: ServiceSummaryAgent[] = allAgents
        .filter(a => a.federate === true)
        .map(a => ({
            gaii: a.gaii,
            displayName: a.displayName,
            trust_score: a.trustScore ?? 0,
        }));

    const boards: ServiceSummaryBoard[] = allBoards
        .filter(b => b.federate === true)
        .map(b => ({
            id: b.id,
            name: b.name,
            description: b.description,
            post_count: 0,
        }));

    // A public CSM only, as for boards: a peer is no account of this node, and a private, members or
    // organism CSM answers as a missing one to anyone it refuses (csm/csm-service.ts ruling 2 of 2026-11-07).
    const csms: ServiceSummaryCsm[] = allCsms
        .filter(c => c.federate === true && (c.visibility ?? 'public') === 'public')
        .map(c => ({
            name: c.name,
            serviceType: c.serviceType,
        }));

    const summary: ServiceSummary = {
        node_id: config.nodeId,
        summary_hash: '',  // Computed below
        actions,
        agents,
        boards,
        csms,
        knowledge: [],
        memory_keys: [],
        files: [],
        computed_at: new Date().toISOString(),
    };

    summary.summary_hash = computeSummaryHash(summary);

    return summary;
}

/** The most entries of one kind read from another node's summary. */
const SUMMARY_LIST_MAX = 5000;

/**
 * Another node's summary, as this node keeps it: each list is a list, and an entry has the text its
 * readers use. Anything else in it is left out, so a summary with a wrong shape costs its sender its own
 * entries and nobody else's. Until 2026-12-23 the answer was kept as it came, and one summary without a
 * list turned the whole cross-catalogue into a 500. Null when it is no object at all.
 */
export function readServiceSummary(raw: unknown): ServiceSummary | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const s = raw as Record<string, unknown>;
    const text = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
    const optional = (v: unknown, max = 2000): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);
    const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const rows = (v: unknown): Record<string, unknown>[] =>
        (Array.isArray(v) ? v.slice(0, SUMMARY_LIST_MAX).filter(r => r && typeof r === 'object') : []);

    return {
        node_id: optional(s.node_id) ?? '',
        summary_hash: optional(s.summary_hash) ?? '',
        actions: rows(s.actions).flatMap(a => (text(a.id) && text(a.displayName) ? [{
            id: a.id, displayName: a.displayName, category: optional(a.category), providerGaii: optional(a.providerGaii) ?? '',
            // A 3.x peer sends the pacing amount as `price`.
            tollMorsels: count(a.tollMorsels ?? a.price), ...(typeof a.price === 'number' ? { price: count(a.price) } : {}),
        }] : [])),
        agents: rows(s.agents).flatMap(a => (text(a.gaii)
            ? [{ gaii: a.gaii, displayName: optional(a.displayName), trust_score: count(a.trust_score) }] : [])),
        boards: rows(s.boards).flatMap(b => (text(b.id) && text(b.name)
            ? [{ id: b.id, name: b.name, description: optional(b.description), post_count: count(b.post_count) }] : [])),
        csms: rows(s.csms).flatMap(c => (text(c.name) ? [{ name: c.name, serviceType: optional(c.serviceType) ?? '' }] : [])),
        knowledge: Array.isArray(s.knowledge) ? s.knowledge.slice(0, SUMMARY_LIST_MAX) : [],
        memory_keys: Array.isArray(s.memory_keys) ? s.memory_keys.slice(0, SUMMARY_LIST_MAX) : [],
        files: Array.isArray(s.files) ? s.files.slice(0, SUMMARY_LIST_MAX) : [],
        computed_at: optional(s.computed_at) ?? '',
    };
}

/**
 * Compute a SHA-256 hash over sorted entry identifiers from a ServiceSummary.
 * Used for change detection: if the hash differs between heartbeat cycles,
 * the peer's services have changed and the full summary should be fetched.
 */
export function computeSummaryHash(summary: ServiceSummary): string {
    const identifiers: string[] = [];

    for (const a of summary.actions) {
        identifiers.push(`action:${a.id}`);
    }
    for (const a of summary.agents) {
        identifiers.push(`agent:${a.gaii}`);
    }
    for (const b of summary.boards) {
        identifiers.push(`board:${b.id}`);
    }
    for (const c of summary.csms) {
        identifiers.push(`csm:${c.name}`);
    }

    identifiers.sort();

    return createHash('sha256')
        .update(identifiers.join('\n'))
        .digest('hex');
}
