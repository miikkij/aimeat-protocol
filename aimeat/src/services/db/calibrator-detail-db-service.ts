/**
 * @file src/services/db/calibrator-detail-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Purpose-built Application DB Service for the profile Calibrator "project detail" view — the
 *   ONE read behind GET /v1/calibrator/:id/detail. Opening a project fired a 4-request waterfall:
 *   getProject (project + dimensions), listVersions, getVersion(current), and listBatches — each awaited
 *   before the next, and every one a separate memory scan under the SAME `calibrator.{id}.` prefix. This
 *   composes all of it from a SINGLE prefix scan for the owner, partitioning the records client-side by key
 *   sub-prefix (project / dimensions / version.* / batch.*). Single-master: the Calibrator detail mount
 *   only. The individual endpoints stay for interactive re-fetches (post-version-create, live-update batch
 *   reload) and for the template-backfill write, which lives in the route where the default templates do.
 *
 * @structure CalibratorDetailService.overview(reader, projectId, ownerGaii?) → { project, dimensions, versions, currentVersion, batches } | null
 * @usage const detail = await createCalibratorDetailService(storage).overview(readerFor({ storage, config }, req.auth), id, ownerGhii);
 * @version-history
 *   v1.2.2 — 2026-12-30 — versionSummaries and batchSummaries, which services/calibrator/projects.ts uses too:
 *     a stored record of another form is left out instead of failing the page (security review portion 98, V3-11).
 *   v1.2.1 — 2026-12-24 — The records given to an operator service's agent are noted for the person's feed
 *     line (services/operator-services/read-log.ts; security review, item 49.5).
 *   v1.2.0 — 2026-11-19 — overview takes the owner whose records it scans (default: the reader's
 *     identity, as before), so the owner's agent reads the owner's calibration
 *     (services/calibrator/projects.ts projectDetail).
 *   v1.1.0 — 2026-09-29 — TARGET-082 V4: takes the caller's ContentReader instead of an identity; every
 *     record of the scan passes presentMemories, so a record the reader may not see is left out (the
 *     project itself answers null, which the route maps to 404).
 *   v1.0.0 — 2026-07-16 — Phase 4: fold the Calibrator detail mount's 4-read waterfall into one prefix scan.
 */
import type { Storage } from '../../storage/interface.js';
import { dateValue, numberValue, objectValue, wholeValue } from '../../utils/stored-value.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import type { ContentReader } from '../classification/reader.js';
import { presentMemories } from '../classification/present-memory.js';
import { noteServiceRead } from '../operator-services/read-log.js';

/** The objects of a stored list; anything else in it is left out. */
export const objectsOf = (raw: unknown): Array<Record<string, unknown>> => (Array.isArray(raw) ? raw.filter(item => !!objectValue(item)) : []);
/** When a stored record was made, for sorting: 0 when it does not say. */
const madeAt = (record: Record<string, unknown>): number => Date.parse(dateValue(record.createdAt) ?? '') || 0;
/** Newest first. */
export const byNewest = (a: Record<string, unknown>, b: Record<string, unknown>): number => madeAt(b) - madeAt(a);
/** The score a model of a stored batch got, or null. */
export const scoreOf = (model: Record<string, unknown>): number | null => numberValue(objectValue(model.step2_analysis)?.overallScore) ?? null;

/** The versions of a project as the page lists them, oldest first. A record that names no version is left out. */
export function versionSummaries(records: ReadonlyArray<{ value: unknown }>): CalibratorDetail['versions'] {
  return records.map(r => objectValue(r.value))
    .filter((v): v is Record<string, unknown> => wholeValue(v?.version) !== undefined)
    .map(v => ({ version: v.version, changelog: typeof v.changelog === 'string' ? v.changelog : '', createdAt: dateValue(v.createdAt) }))
    .sort((a, b) => (a.version as number) - (b.version as number));
}

/** The batches of a project as the page lists them, newest first. A record that names no batch is left out. */
export function batchSummaries(records: ReadonlyArray<{ value: unknown }>): Array<Record<string, unknown>> {
  return records.map(r => objectValue(r.value))
    .filter((b): b is Record<string, unknown> => typeof b?.batchId === 'string')
    .sort(byNewest)
    .map(b => {
      const models = objectsOf(b.models);
      return {
        batchId: b.batchId,
        createdAt: dateValue(b.createdAt),
        promptVersion: b.promptVersion,
        status: b.status,
        modelCount: models.length,
        scores: models.map(model => ({ modelId: model.modelId, modelLabel: model.modelLabel, overallScore: scoreOf(model) })),
      };
    });
}

export interface CalibratorDetail {
  project: Record<string, unknown>;
  dimensions: unknown;
  versions: Array<{ version: unknown; changelog: unknown; createdAt: unknown }>;
  currentVersion: unknown;
  batches: Array<Record<string, unknown>>;
}

export class CalibratorDetailService {
  constructor(private readonly storage: Storage) {}

  /**
   * The Calibrator project-detail mount for one owner in a single read scope. Returns null when the project
   * key is absent (the route maps that to 404). The `project` value is returned as stored — the route
   * applies the lazy template backfill (it owns the default-template constants).
   */
  overview(reader: ContentReader, projectId: string, ownerGaii: string = reader.identity): Promise<CalibratorDetail | null> {
    return runInReadScope(async () => {
      const prefix = `calibrator.${projectId}.`;
      const all = await presentMemories(reader, await this.storage.listMemory(ownerGaii, { prefix }));
      // An operator service's agent reading here writes the person's feed line (read-log.ts).
      noteServiceRead(reader.principal, all);

      const project = objectValue(all.find(m => m.key === `${prefix}project`)?.value);
      if (!project) return null;

      const dimensions = objectsOf(all.find(m => m.key === `${prefix}dimensions`)?.value);

      const versionPrefix = `${prefix}version.`;
      const versionRecs = all.filter(m => m.key.startsWith(versionPrefix));
      const versions = versionSummaries(versionRecs);

      const cur = wholeValue(project.currentVersion) ?? 0;
      const currentVersion = cur > 0
        ? (versionRecs.find(m => m.key === `${versionPrefix}${cur}`)?.value ?? null)
        : null;

      const batchPrefix = `${prefix}batch.`;
      const batches = batchSummaries(all.filter(m => m.key.startsWith(batchPrefix)));

      return { project, dimensions, versions, currentVersion, batches };
    });
  }
}

/** Assemble the Calibrator detail composite over the given storage. */
export function createCalibratorDetailService(storage: Storage): CalibratorDetailService {
  return new CalibratorDetailService(storage);
}
