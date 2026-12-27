/**
 * @file src/services/home/server-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI work this server does for a person on a clock, with no agent and no computer:
 *   their `ai` schedules, each with its newest answer in one sentence. The Agents page lists them
 *   beside the agents, because to the person both are work an AI does for them.
 *
 *   The answer is one memory record, written over at each run, so a row reads one record
 *   (`output_key`, which the page opens whole). A run that failed after the last answer shows why, in
 *   the answer's place.
 * @structure ServerWork · readServerWork(storage, ownerGhii, jobs)
 * @usage const server_work = await readServerWork(storage, ownerGhii, jobs);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import type { ScheduledJobRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { inStoredSpelling } from '../schedule/stored-names.js';
import { nodeSourcesOf } from '../schedule/source-ids.js';
import { textOf } from '../task/result-delivery.js';
import { resultSentence } from './feed-results.js';

/** How many rows one answer has: each costs a memory read. */
export const MAX_SERVER_WORK = 40;

export interface ServerWork {
  /** The schedule's id: pause, run and delete it with /v1/schedules/{id}. */
  id: string;
  name: string;
  enabled: boolean;
  cron: string;
  timezone: string | null;
  next_run_at: string | null;
  /** The agent that made it, or null when the person or an app did. */
  made_by: string | null;
  /** The lists of this server it reads (services/schedule/source-ids.ts). */
  sources: string[];
  /** The person's memory record its answer is in. */
  output_key: string;
  latest: { status: 'done' | 'failed'; said: string; at: string } | null;
}

async function latestOf(storage: Storage, ownerGhii: string, job: ScheduledJobRecord, key: string): Promise<ServerWork['latest']> {
  if (!job.lastRunAt) return null;
  if (job.lastRunResult === 'error') return { status: 'failed', said: job.lastRunError ?? '', at: job.lastRunAt };
  const rec = await storage.getMemory(ownerGhii, key);
  return rec ? { status: 'done', said: resultSentence(textOf(rec.value)), at: rec.updatedAt || job.lastRunAt } : null;
}

/** The person's `ai` schedules, the running ones first and then by the newest run. */
export async function readServerWork(storage: Storage, ownerGhii: string, jobs: readonly ScheduledJobRecord[]): Promise<ServerWork[]> {
  const mine = jobs.filter((j) => j.type === 'ai' && j.ownerScope === ownerGhii)
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (b.lastRunAt ?? b.createdAt).localeCompare(a.lastRunAt ?? a.createdAt))
    .slice(0, MAX_SERVER_WORK);
  return Promise.all(mine.map(async (j) => {
    const input = inStoredSpelling(j.type, j.input);
    const key = typeof input.outputKey === 'string' && input.outputKey ? input.outputKey : `scheduler.${j.id}.output`;
    const sources = nodeSourcesOf(input.inputSources);
    let latest: ServerWork['latest'] = null;
    try { latest = await latestOf(storage, ownerGhii, j, key); }
    // The row is still drawn; only its latest answer is missing.
    catch (err) { logger.warn('home agents: the answer of a schedule could not be read', { id: j.id, error: String(err) }); }
    return {
      id: j.id, name: j.displayName || j.name, enabled: j.enabled, cron: j.cron, timezone: j.timezone ?? null,
      next_run_at: j.enabled ? j.nextRunAt ?? null : null,
      made_by: j.createdByAgent && (j.createdBy ?? '').includes('#') ? parseGaiiLoose(j.createdBy!).agent || null : null,
      sources: sources.ok ? sources.ids : [], output_key: key, latest,
    };
  }));
}
