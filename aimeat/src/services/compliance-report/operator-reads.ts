/**
 * @file src/services/compliance-report/operator-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node-wide compliance reads as an operator, or an operator's agent, makes them: the
 *   report, a kept copy of it, the draft of the use-case register, and the snapshot that keeps a copy.
 *   Each of them holds every account's AI activity, so each leaves one line in the operator's trail
 *   (services/operator-record/access-audit.ts), written after the read and before the answer goes out. The
 *   endpoints and the MCP tools both call these, so neither can answer without the line: the tools
 *   read the same documents and left none.
 *
 *   The caller has asked the operator question and the compliance word already. The monthly job and
 *   the mailed report build their report themselves: nobody reads through them.
 * @structure readNodeReport() · readKeptReport() · readRegisterDraft() · keepSnapshot()
 * @usage const report = await readNodeReport({ storage, config }, principal, { sinceDays: 30 });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: the rows of routes/admin/compliance.ts, for the tools too (security
 *     review portion 52).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { operatorActor, recordOperatorNodeAct } from '../operator-record/access-audit.js';
import { draftRegisterFromActivity } from '../compliance/draft.js';
import { saveComplianceSnapshot, type SnapshotResult } from './monthly-job.js';
import { readStoredReport } from '../compliance-record/register.js';
import { buildComplianceReport, type ComplianceReport, type ComplianceReportOptions } from './report.js';

interface Deps { storage: Storage; config: AimeatConfig }

/** `principal` is the exact identity that asked (resolveIdentity): the operator, or their agent. */
const line = (principal: string, action: string, meta: Record<string, string | number>): void =>
  recordOperatorNodeAct({ ...operatorActor(principal), area: 'compliance', action, meta });

/** The node-wide report. */
export async function readNodeReport(
  { storage, config }: Deps, principal: string, opts: Omit<ComplianceReportOptions, 'ownerGhii'> = {},
): Promise<ComplianceReport> {
  const report = await buildComplianceReport(storage, config, opts);
  line(principal, 'report', {
    period: `${report.scope.period.from}..${report.scope.period.to}`,
    usecases: report.register.usecases.length, gaps: report.gaps.length,
  });
  return report;
}

/** One kept report by its id, or null when nothing is stored under it. */
export async function readKeptReport({ storage, config }: Deps, principal: string, id: string): Promise<unknown | null> {
  const stored = await readStoredReport(storage, config.nodeId, id);
  if (stored) line(principal, 'report', { id });
  return stored;
}

/** The node's draft of the use-case register, from what ran. */
export async function readRegisterDraft(
  { storage, config }: Deps, principal: string, opts: { sinceDays?: number } = {},
): ReturnType<typeof draftRegisterFromActivity> {
  const draft = await draftRegisterFromActivity(storage, config, opts);
  line(principal, 'draft', { usecases: draft.usecases.length });
  return draft;
}

/** Keep the report as it stands now. */
export async function keepSnapshot({ storage, config }: Deps, principal: string, opts: { sinceDays?: number } = {}): Promise<SnapshotResult> {
  const saved = await saveComplianceSnapshot(config, storage, opts);
  line(principal, 'snapshot', { id: saved.id, gaps: saved.gaps, usecases: saved.usecases });
  return saved;
}
