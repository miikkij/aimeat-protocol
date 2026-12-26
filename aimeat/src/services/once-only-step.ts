/**
 * @file src/services/once-only-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record that says a once-per-node boot step has run, taken as a claim BEFORE the
 *   work. Every boot step of server-bootstrap/service-init.ts read its record, did the work when the
 *   record was missing and wrote it at the end, so two node processes that start together on one
 *   database both found it missing and both did the work (aimeat.io has run two processes on one
 *   database, services/schedule/fire-claim.ts). The claim is the same record: a `running` value
 *   written with createMemoryIfAbsent (or setMemoryIfVersion over a lapsed claim), so of two processes
 *   exactly one gets it. The winner does the work and writes the step's own record over its claim on
 *   the claim's version (finish); a step that throws removes its claim (release), so the next start
 *   runs it again, as before.
 *
 *   A LAPSED CLAIM. A process that stops between the claim and finish leaves a `running` record. The
 *   claim names its process (services/process-lease.ts), so the next start sees that the process ended
 *   and takes the claim over at once. A claim that names none (made by a CLI command, or before
 *   2026-12-26), or one read by a process that keeps no lease, counts as lapsed after
 *   ONCE_ONLY_LEASE_MS. Until then a start skips the step and a later one runs it: a step that runs late
 *   is a smaller harm than one that runs twice. A step that may not be late waits
 *   (server-bootstrap/closing-step.ts). The steps take seconds.
 *
 *   The done record keeps the value each step always wrote, so whatever reads it reads it unchanged.
 *
 *   WHEN THE RULE TOOK EFFECT. A keep step exempts what existed before its rule. A step that runs
 *   late (after a throw or a lapsed claim) ran at a time the node already served under the rule, so
 *   "now" is the wrong cutoff. The first claim writes `<key>.first-seen` once, release() and a lapsed
 *   claim leave it, finish() removes it, and every claim carries it as `ruleSince`; so it exists only
 *   while the step is unfinished, and a keep step keeps only what was made before it
 *   (keptBefore, madeBefore; secaudit2026oct26, late-rerun-keeps-state-made-under-new-rule).
 * @structure ONCE_ONLY_LEASE_MS · OnceOnlyClaim · ruleSinceKey · firstTriedAt · keptBefore · madeBefore ·
 *   claimOnceOnlyStep(storage, owner, key, now?) · onceOnlyStepState(storage, owner, key)
 * @usage
 *   const claim = await claimOnceOnlyStep(storage, `system@${nodeId}`, KEY);
 *   if (!claim) return { ran: false };
 *   try { ...work...; await claim.finish({ at, ... }); } catch (err) { await claim.release(); throw err; }
 * @version-history
 *   2026-12-26 — A claim names its process, and one whose process ended is taken over at once;
 *     onceOnlyStepState (security review portion 77, F-5b6f8e418d).
 *   2026-12-22 — firstTriedAt: a reader of what a step moves asks when the step was first tried
 *     (services/service-records.ts; security review portion 31).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — secaudit2026oct26: a claim carries ruleSince, the time the node first tried the
 *     step, kept in `<key>.first-seen` across a release; keptBefore and madeBefore for the steps.
 *   v1.0.0 — 2026-10-18 — Initial (check:atomic-writes, the boot migration sites).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, MemoryRecord } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { leaseKeeper, processEnded, type ProcessRef } from './process-lease.js';

/** How long a claim stands before another start may take it over, when its process cannot be asked. */
export const ONCE_ONLY_LEASE_MS = 15 * 60_000;

/** The value of a claim that is still running. A record without `state: 'running'` is a step that ran. */
interface RunningClaim { state: 'running'; claimId: string; claimedAt: string; by?: ProcessRef }

/** The node whose steps `owner` (`system@<node>`) keeps. */
const nodeOf = (owner: string): string => owner.slice(owner.indexOf('@') + 1);

/** Whether a claim still stands: it is younger than the lease and its process has not ended. */
async function stands(storage: Storage, owner: string, held: RunningClaim, now: number): Promise<boolean> {
  return Date.parse(held.claimedAt) + ONCE_ONLY_LEASE_MS > now && !await processEnded(storage, nodeOf(owner), held.by);
}

function runningClaim(value: unknown): RunningClaim | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<RunningClaim>;
  return v.state === 'running' && typeof v.claimId === 'string' && typeof v.claimedAt === 'string' ? v as RunningClaim : null;
}

/** What the process that won the claim holds. */
export interface OnceOnlyClaim {
  /** Write the step's record over the claim, on the claim's version. */
  finish(value: Record<string, unknown>): Promise<void>;
  /** Remove the claim after a failed run, so the next start runs the step again. */
  release(): Promise<void>;
  /**
   * When this node first tried the step (ISO): the time its rule took effect here. Written once and
   * never removed, so a step that failed or whose claim lapsed and runs at a later start still keeps
   * only what existed then, never what was made under the new rule meanwhile (secaudit2026oct26).
   */
  ruleSince: string;
}

/** The record beside a step's own that holds when the node first tried it. */
export function ruleSinceKey(key: string): string { return `${key}.first-seen`; }

/** When the node first tried the step under `owner`'s `key`, or null: never tried, or finished. Writes nothing. */
export async function firstTriedAt(storage: Storage, owner: string, key: string): Promise<string | null> {
  const v = (await storage.getMemory(owner, ruleSinceKey(key)))?.value as { at?: unknown } | undefined;
  return typeof v?.at === 'string' ? v.at : null;
}

/**
 * The time `key`'s rule took effect on this node: the first-seen record, written now when there is
 * none. Two processes that start together both read the one that landed first.
 */
async function ruleSince(storage: Storage, owner: string, key: string, at: string): Promise<string> {
  const k = ruleSinceKey(key);
  const read = () => firstTriedAt(storage, owner, key);
  const known = await read();
  if (known) return known;
  const rec: MemoryRecord = {
    key: k, ownerGaii: owner, value: { at }, visibility: 'private', tags: ['migration'],
    ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  };
  await storage.createMemoryIfAbsent(rec);
  return (await read()) ?? at;
}

/** The cutoff a keep step compares creation times with: the earlier of `existedBefore` and the rule's first-seen time. */
export function keptBefore(claim: Pick<OnceOnlyClaim, 'ruleSince'>, existedBefore?: string): number {
  const since = Date.parse(claim.ruleSince);
  const given = Date.parse(existedBefore ?? claim.ruleSince);
  return Math.min(Number.isNaN(since) ? Date.now() : since, Number.isNaN(given) ? Date.now() : given);
}

/** Made before `cutoff`? A record with no readable time counts as made before, as the steps treated it. */
export function madeBefore(at: string | undefined | null, cutoff: number): boolean {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) || t < cutoff;
}

/** Where the step recorded under `owner`'s `key` is: it ran, a live claim stands on it, or neither. */
export async function onceOnlyStepState(storage: Storage, owner: string, key: string): Promise<'done' | 'held' | 'open'> {
  const rec = await storage.getMemory(owner, key);
  if (!rec) return 'open';
  const held = runningClaim(rec.value);
  if (!held) return 'done';
  return await stands(storage, owner, held, Date.now()) ? 'held' : 'open';
}

/**
 * Claim the once-only step recorded under `owner`'s `key`. Null when it has run, or a claim on it
 * stands (stands), or another process claimed it first.
 */
export async function claimOnceOnlyStep(storage: Storage, owner: string, key: string, now: number = Date.now()): Promise<OnceOnlyClaim | null> {
  const prior = await storage.getMemory(owner, key);
  if (prior) {
    const held = runningClaim(prior.value);
    if (!held) return null;
    if (await stands(storage, owner, held, now)) return null;
  }
  const by = leaseKeeper(nodeOf(owner));
  const claimId = randomUUID();
  const at = new Date(now).toISOString();
  const since = await ruleSince(storage, owner, key, at);
  const claim: MemoryRecord = {
    key, ownerGaii: owner, value: { state: 'running', claimId, claimedAt: at, ...(by ? { by } : {}) }, visibility: 'private', tags: ['migration'],
    // Never swept: a record that expired would run the step again at the next start.
    ttlHours: null, version: (prior?.version ?? 0) + 1, createdAt: prior?.createdAt ?? at, updatedAt: at,
  };
  const won = prior
    ? !!await storage.setMemoryIfVersion(claim, prior.version)
    : !!await storage.createMemoryIfAbsent(claim);
  if (!won) return null;
  if (prior) logger.warn(`Boot step ${key}: a claim from ${runningClaim(prior.value)?.claimedAt} never finished; running the step now`);

  return {
    ruleSince: since,
    async finish(value: Record<string, unknown>): Promise<void> {
      const done: MemoryRecord = { ...claim, value, version: claim.version + 1, updatedAt: new Date().toISOString() };
      const written = !!await storage.setMemoryIfVersion(done, claim.version);
      // Only a takeover after the lease changes the claim, and that process writes its own record.
      if (!written) logger.warn(`Boot step ${key}: another process took the step over after its claim lapsed; its record stands`);
      // The step is done, so the first-seen time has nothing left to bound; a step whose done record
      // is removed later runs as on a node that never ran it. A storage without deleteMemory keeps
      // the record, which only bounds a step that already finished.
      else if (typeof storage.deleteMemory === 'function') await storage.deleteMemory(owner, ruleSinceKey(key), owner)
        .catch(err => logger.warn(`Boot step ${key}: the first-seen record was not removed`, { error: String(err) }));
    },
    async release(): Promise<void> {
      const current = await storage.getMemory(owner, key);
      if (runningClaim(current?.value)?.claimId === claimId) await storage.deleteMemory(owner, key, owner);
    },
  };
}
