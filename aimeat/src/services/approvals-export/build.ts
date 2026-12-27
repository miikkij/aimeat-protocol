/**
 * @file src/services/approvals-export/build.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes one approvals export job: reads the rows of its reach and span
 *   (sources.ts), cuts them to the row limit (rows.ts), makes the files (files.ts), has the node
 *   sign the export's checksum (services/attestation/attestation.ts createNodeAttestation, kind
 *   `approvals-export`), and writes one ZIP with the same writer the data export uses
 *   (services/export-files/zip-volumes.ts): the CSV files, summary.md, summary.pdf, checksums.txt
 *   and attestation.json, the signed record with the address that verifies it.
 *
 *   The data export's runner calls this for a job of kind `approvals`
 *   (services/owner-export/runner.ts): one queue, one folder, one download link for both.
 *
 *   The signed record is public to whoever holds its id, so its payload names the node, the job, the
 *   reach, the time, the row count and each file's checksum, and never the account or the organism.
 *   Between the files it calls the runner's checkpoint (`turn`), where a job past its time limit
 *   yields the node's export slot to a waiting job and continues on its next turn (runner.ts).
 * @structure buildApprovalsExport(deps, job, signal, onProgress, turn?, dir?) → { volumes, result }
 * @usage const { volumes, result } = await buildApprovalsExport(deps, job, controller.signal, p => ...);
 * @version-history
 *   2026-12-23 — `dir`: the folder the runner made for the job, so a change of the export folder while
 *     the rows are read does not move the write (security review portion 50, F-34e806e9c1).
 *   v1.2.0 — 2026-12-23 — workflow_answers_from: from which time the workflow answers are complete (coherence review of
 *     portion 39, C6).
 *   v1.1.0 — 2026-12-14 — `turn`: the runner's checkpoint between the files (decision of 2026-12-14).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { createT } from '../../i18n.js';
import { createNodeAttestation } from '../attestation/attestation.js';
import { ExportStopped } from '../export-files/export-stopped.js';
import { exportFolderPath } from '../export-files/folders.js';
import { VolumeWriter, type ExportVolume } from '../export-files/zip-volumes.js';
import type { ApprovalsExportResult, ExportJob } from '../export-files/job-store.js';
import { cutRows } from './internal/rows.js';
import { CollectStopped, collectApprovalRows } from './internal/sources.js';
import { buildExportFiles } from './internal/files.js';

export interface BuildDeps { storage: Storage; config: AimeatConfig }

/** The attestation kind of an export's signed checksum. */
export const APPROVALS_ATTESTATION_KIND = 'approvals-export';

export async function buildApprovalsExport(
  deps: BuildDeps, job: ExportJob, signal: AbortSignal,
  onProgress: (part: string, bytes: number) => void,
  turn: () => Promise<void> = async () => {},
  dir: string = exportFolderPath(deps.config, job.folder),
): Promise<{ volumes: ExportVolume[]; result: ApprovalsExportResult }> {
  const { storage, config } = deps;
  const ask = job.approvals;
  if (!ask) throw new Error(`The job ${job.id} is no approvals export.`);
  const span = { ...(ask.from ? { from: ask.from } : {}), ...(ask.to ? { to: ask.to } : {}) };

  onProgress('rows', 0);
  let collected;
  try {
    collected = await collectApprovalRows(deps, {
      reach: ask.reach, span, maxRows: ask.maxRows,
      ...(ask.reach === 'own' ? { ownerGhii: job.ghii } : {}),
      ...(ask.organism ? { organism: ask.organism } : {}),
    }, signal);
  } catch (err) {
    if (err instanceof CollectStopped) throw new ExportStopped('cancelled', err.message);
    throw err;
  }
  const { rows, cut, next_to } = cutRows(collected.rows, ask.maxRows);
  // A source that stopped at its read bound matters only when the kept rows reach back that far.
  const oldest = rows.length ? rows[rows.length - 1].at : undefined;
  const stopped = cut ? [] : collected.stopped;
  const answersFrom = collected.answersFrom && !(cut && oldest && collected.answersFrom < oldest) ? collected.answersFrom : undefined;

  const madeAt = new Date().toISOString();
  const organism = ask.organism ? await storage.getOrganism(ask.organism) : null;
  const built = await buildExportFiles(rows, {
    node: config.nodeId, job: job.id, madeAt, reach: ask.reach,
    subject: ask.reach === 'own' ? job.ghii : ask.reach === 'organism' ? `${organism?.name ?? ''} (${ask.organism})` : config.nodeId,
    ...(ask.reach === 'node' && ask.organism ? { narrowedTo: `${organism?.name ?? ''} (${ask.organism})` } : {}),
    ...span, maxRows: ask.maxRows, cut, ...(next_to ? { nextTo: next_to } : {}), stopped,
    ...(answersFrom ? { answersFrom } : {}),
  }, createT(ask.lang));

  if (signal.aborted) throw new ExportStopped('cancelled', 'The approvals export was cancelled.');
  const listed = built.files.map(f => ({ name: f.name, sha256: f.sha256, bytes: f.bytes }));
  const attestation = await createNodeAttestation(storage, config, {
    kind: APPROVALS_ATTESTATION_KIND, reference: job.id,
    payload: {
      type: 'aimeat.approvals-export/v1', node: config.nodeId, export: job.id, reach: ask.reach,
      made_at: madeAt, rows: rows.length, checksums_sha256: built.checksumsSha256, files: listed,
    },
  });

  const writer = new VolumeWriter(dir, `aimeat-export-approvals-${ask.reach}-${madeAt.slice(0, 10)}`, config.exportVolumeMb * 1024 * 1024);
  try {
    for (const f of built.files) {
      await writer.add(f.name, f.data);
      onProgress('files', writer.total());
      await turn();
    }
    await writer.add('attestation.json', JSON.stringify({
      what: 'The node\'s signed record of this export\'s checksum: the SHA-256 of checksums.txt.',
      attestation: attestation.id,
      verify_url: `${config.baseUrl}/v1/attestations/${attestation.id}`,
      checksums_sha256: built.checksumsSha256,
      record: attestation,
    }, null, 2));
    const volumes = await writer.finish();
    return {
      volumes,
      result: {
        rows: rows.length, by_source: built.bySource, cut, ...(next_to ? { next_to } : {}),
        ...(stopped.length ? { read_stopped: stopped } : {}),
        ...(answersFrom ? { workflow_answers_from: answersFrom } : {}),
        ...(oldest ? { oldest, newest: rows[0].at } : {}),
        checksums_sha256: built.checksumsSha256, attestation: attestation.id, files: listed,
      },
    };
  } catch (err) {
    writer.abort();
    throw err;
  }
}
