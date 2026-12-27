/**
 * @file src/services/ai-jobs/reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which job namespaces a REST read of the AI jobs reaches (GET /v1/ai/jobs, GET
 *   /v1/ai/jobs/:id, POST /v1/ai/jobs/:id/cancel), and the three reads over them.
 *
 *   TWO PLACES A JOB OF AN AGENT CAN BE. The node MCP tools (mcp/ai-jobs.ts) store every job under the
 *   account's GHII and fence the reads with an AiJobViewer. POST /v1/ai/jobs stores a job under the
 *   caller's own identity, and under the account's GHII when the body says `owner_scope: true` (the
 *   CLI dispatch and the connector MCP send it, so they store where the node MCP stores). A read
 *   therefore looks in both: the account's GHII with the MCP tools' fence, then the caller's own
 *   namespace. A job only lands under the GHII through one of those two code paths, so the fence and
 *   the namespace each read what they read before.
 *
 *   THE OWNER SEES WHAT THEIR AGENTS HOLD (.claude/rules/security.md). A caller that reads as the
 *   owner (the owner in person, an agent holding memory:read-as-owner) also reads the namespaces of
 *   the account's agents, so a job an agent stored under its own GAII is the person's to read and stop.
 *   One direction only: an agent without that word reads its own namespace and its own GHII jobs.
 *
 *   Every other caller (an app grant, an ecosystem app, a visitor, the anonymous principal) reads its
 *   own namespace with no fence, as these routes always did.
 * @structure AiJobReach · aiJobReachOf(storage, caller) · listJobsInReach · noteJobReads · getJobInReach · cancelJobInReach
 * @usage const reach = await aiJobReachOf(storage, callerOf(req, nodeId, storage)); await getJobInReach(service, reach, id);
 * @version-history
 *   v1.0.2 — 2026-12-24 — A job read as the owner is noted for the person's feed line (security review, item 49.5).
 *   v1.0.1 — 2026-12-15 — The owner's agents are read through loadOwnerAgents (check:owner-agent-reads).
 *   v1.0.0 — 2026-12-15 — Initial: the REST reads reach the account's GHII as the node MCP does, and an
 *     owner-reader reaches its agents' namespaces (wish-cli-surface-lane-the-mcp-suites-run-through-the-cli-handlers).
 */
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { readsAsOwner } from '../owner-scope/scope-read.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { AiJobError, type AiJobService } from './index.js';
import type { AiJobLogEntry, AiJobRecord, AiJobState, AiJobViewer } from './types.js';
import { liveKey } from './internal/store.js';
import { noteServiceRead } from '../operator-services/read-log.js';

type AnyJob = AiJobRecord | AiJobLogEntry;

export interface AiJobReach {
    /** The namespace read first; the account's GHII for a person and their agents. */
    first: string;
    /** The fence on `first`: the MCP tools' viewer. Absent when `first` is the caller's own namespace. */
    viewer?: AiJobViewer;
    /** Namespaces read after `first`, with no fence: the caller's own, and its account's agents for an owner-reader. */
    also: string[];
}

/** Where this caller's job reads reach. One agent list read for an owner-reader, nothing else. */
export async function aiJobReachOf(storage: Storage, caller: CallerContext): Promise<AiJobReach> {
    if (caller.visitor || caller.anonymous || (caller.kind !== 'owner' && caller.kind !== 'agent')) {
        return { first: caller.principal, also: [] };
    }
    const all = readsAsOwner(caller);
    const also = caller.principal === caller.ownerGhii ? [] : [caller.principal];
    if (all) {
        for (const agent of await loadOwnerAgents(storage, caller.owner)) {
            if (agent.gaii && !also.includes(agent.gaii) && agent.gaii !== caller.ownerGhii) also.push(agent.gaii);
        }
    }
    return { first: caller.ownerGhii, viewer: { principal: caller.principal, all }, also };
}

/** The list, merged over the reach, newest first, at most `limit` (1 to 500, default 50) as listJobs counts it. */
export async function listJobsInReach(
    service: AiJobService, reach: AiJobReach, opts: { state?: AiJobState | 'live' | 'all'; limit?: number } = {},
): Promise<AnyJob[]> {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 500);
    const lists = [await service.listJobs(reach.first, { ...opts, ...(reach.viewer ? { viewer: reach.viewer } : {}) })];
    for (const ns of reach.also) lists.push(await service.listJobs(ns, opts));
    const seen = new Set<string>();
    const out: AnyJob[] = [];
    for (const job of lists.flat()) {
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        out.push(job);
    }
    const shown = out.sort((a, b) => (b.queued_at ?? '').localeCompare(a.queued_at ?? '')).slice(0, limit);
    noteJobReads(reach.viewer, shown);
    return shown;
}

/**
 * The jobs this viewer reads as the owner, for the person's feed line on an operator service's reads:
 * the ones another principal started. A job is named by its record's key.
 */
export function noteJobReads(viewer: AiJobViewer | undefined, jobs: readonly Pick<AnyJob, 'id' | 'created_by'>[]): void {
    if (viewer?.all) noteServiceRead(viewer.principal, jobs.filter(j => j.created_by !== viewer.principal).map(j => ({ key: liveKey(j.id) })));
}

/** The namespace that holds this job for this caller, and the viewer to read it with; null when none does. */
async function holderOf(service: AiJobService, reach: AiJobReach, jobId: string): Promise<{ ns: string; viewer?: AiJobViewer; job: AnyJob } | null> {
    const firstJob = await service.getJob(reach.first, jobId, reach.viewer);
    if (firstJob) return { ns: reach.first, ...(reach.viewer ? { viewer: reach.viewer } : {}), job: firstJob };
    for (const ns of reach.also) {
        const job = await service.getJob(ns, jobId);
        if (job) return { ns, job };
    }
    return null;
}

/** One job, or null: a job outside the reach reads as missing, as getJob answers a stranger. */
export async function getJobInReach(service: AiJobService, reach: AiJobReach, jobId: string): Promise<AnyJob | null> {
    const job = (await holderOf(service, reach, jobId))?.job ?? null;
    if (job) noteJobReads(reach.viewer, [job]);
    return job;
}

/** Stop one job in the reach; a job outside it is the same 404 a read answers, and keeps running. */
export async function cancelJobInReach(service: AiJobService, reach: AiJobReach, jobId: string): Promise<AnyJob> {
    const at = await holderOf(service, reach, jobId);
    if (!at) throw new AiJobError('NOT_FOUND', 404, 'No such job.');
    return service.cancelJob(at.ns, jobId, at.viewer);
}
