/**
 * @file src/services/extension/acts-for-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-per-node step: a schedule, a workflow or a data product saved before unattended
 *   extension runs read as the agent or the ecosystem app that started them keeps reading with the
 *   owner's reach, as it always did.
 *
 *   WHY. An unattended extension run (services/extension/system-run.ts) judged its reads against the
 *   owner unless the owner chose 'installer', so an agent holding ext:invoke but not the reach to a
 *   file got the file through a schedule or a workflow of the owner's extension, while its direct call
 *   was refused (coherence review C2). The run now reads as the agent or the ecosystem app that started
 *   it (`actsFor`). What was saved before the change keeps the owner's reach (purpose rule 6): its
 *   owner set it up when that was the rule.
 *
 *   WHERE. One record under `system@<nodeId>`, ACTS_FOR_KEEP_STEP_KEY: { at }. A schedule made, a
 *   workflow definition last saved, or a data product definition last saved, before `at` is kept. It
 *   runs before the node serves (server-bootstrap/once-only-keep-steps.ts).
 * @structure ACTS_FOR_KEEP_STEP_KEY · keepUnattendedActsForOnce(storage, config) · savedBeforeActsFor(storage, nodeId, at) ·
 *   ActsFor · unattendedActsFor(storage, nodeId, principal, savedAt)
 * @usage
 *   await keepUnattendedActsForOnce(storage, config);
 *   const actsFor = await unattendedActsFor(storage, nodeId, makerOf(job), job.createdAt);
 * @version-history
 *   2026-12-23 — ActsFor names a run in the owner's name with a list of words, an AI function's
 *     (coherence review, portion 39, C2).
 *   2026-12-18 — unattendedActsFor: the one decision the three callers ask; a data product definition
 *     saved before the step keeps the owner's reach too (security review portion 27, the owner's decision).
 *   2026-12-17 — Initial (security review portion 26, coherence review C2; the owner's decision).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { claimOnceOnlyStep, keptBefore } from '../once-only-step.js';

/** The record under `system@<nodeId>` that says the step has run, and when. */
export const ACTS_FOR_KEEP_STEP_KEY = 'migrations.extension-unattended-acts-for-keep';

/** Record, once per node, the time from which an unattended run reads as the principal that started it. */
export async function keepUnattendedActsForOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<{ ran: boolean }> {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, ACTS_FOR_KEEP_STEP_KEY);
    if (!claim) return { ran: false };
    try {
        await claim.finish({ at: new Date(keptBefore(claim)).toISOString() });
        return { ran: true };
    } catch (err) {
        await claim.release();
        throw err;
    }
}

/**
 * True when a schedule made, or a workflow or a data product saved, at `at` predates the rule and
 * keeps the owner's reach. A node where the step has not run yet keeps everything, and a missing time
 * counts as before.
 */
export async function savedBeforeActsFor(storage: Storage, nodeId: string, at: string | undefined): Promise<boolean> {
    const keep = (await storage.getMemory(`system@${nodeId}`, ACTS_FOR_KEEP_STEP_KEY))?.value as { at?: unknown } | undefined;
    if (!keep || typeof keep.at !== 'string') return true;
    const t = at ? Date.parse(at) : NaN;
    return Number.isNaN(t) || t < Date.parse(keep.at);
}

/** The principal an unattended run reads as (services/extension/system-run.ts SystemRunArgs.actsFor). */
export type ActsFor =
    | { kind: 'agent' | 'ecosystem'; id: string }
    /** An AI function in its owner's name: the owner's account with only the words of the function's list. */
    | { kind: 'owner'; id: string; scopes: string[] };

/**
 * Who an unattended run started by `principal` reads as: the agent or the ecosystem app itself, an AI
 * function's run in its owner's name with the words of its list, or undefined (the owner's reach) for the
 * owner in person, an app grant, and anything saved at `savedAt` before the rule. The one decision the
 * schedule, the workflow step and the data product source ask.
 */
export async function unattendedActsFor(
    storage: Storage, nodeId: string, principal: { kind: string; id: string; scopes?: string[] } | null | undefined, savedAt: string | undefined,
): Promise<ActsFor | undefined> {
    if (!principal?.id) return undefined;
    const actsFor: ActsFor | undefined = principal.kind === 'agent' || principal.kind === 'ecosystem' ? { kind: principal.kind, id: principal.id }
        : principal.kind === 'owner' && principal.scopes ? { kind: 'owner', id: principal.id, scopes: [...principal.scopes] } : undefined;
    if (!actsFor || await savedBeforeActsFor(storage, nodeId, savedAt)) return undefined;
    return actsFor;
}
