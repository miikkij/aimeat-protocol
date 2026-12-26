/**
 * @file src/services/workspace-rows/internal/row-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A row space and the content risk marks (services/content/): what a write of rows queues
 *   for the check, and what a read of rows asks. The row service (row-service.ts) calls both; the rules,
 *   the hold and the marks themselves are the content service's.
 * @structure RowRiskCaller · markWrittenRows · riskOfRows
 * @usage markWrittenRows(deps, caller, { organismId, wsId, namespace }, rows); const rr = await riskOfRows(deps, caller, place, rows);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41): the read half moved from row-service.ts
 *     rowsAsRead; the write half is new, since a member's row was never checked.
 */
import type { Storage, WorkspaceRowRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../../content/risk-intake.js';
import { riskForRead, riskReaderOf, type ReadRisk } from '../../content/risk-read.js';
import { lastWriterOf } from '../row-revisions.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** What the two questions need of a row caller (row-service.ts RowCaller). */
export interface RowRiskCaller {
  principal: string; identity: string; owner: string; roles: string[];
  app?: string; extension?: string; receiver?: boolean; runMirror?: boolean;
}

/** One row space, by its namespace. */
export interface RowPlace { organismId: string; wsId: string; namespace: string }

const subjectOf = (at: RowPlace, rowId: string) => ({ kind: 'row' as const, org: at.organismId, ws: at.wsId, space: at.namespace, id: rowId });

/**
 * Queue rows somebody wrote into the workspace for the check, off the request (content/risk-intake.ts).
 * What an extension brings in counts as content from outside. A receiver and a booking mark their own
 * rows as intake, and the workflow engine's copy of a run is the node's own text.
 */
export function markWrittenRows(deps: Deps, caller: RowRiskCaller, at: RowPlace, rows: ReadonlyArray<Pick<WorkspaceRowRecord, 'rowId' | 'body'>>): void {
  if (caller.receiver || caller.runMirror || deps.config.contentRiskMode === 'off') return;
  for (const r of rows) {
    contentRiskAfterWrite(deps, subjectOf(at, r.rowId), {
      ...(caller.extension ? { point: 'intake' as const } : { point: 'shared-write' as const, writer: caller.identity }), text: contentRiskTextOf(r.body),
    });
  }
}

/** What the marks and the holds say about these rows to this caller, in their order. */
export async function riskOfRows(deps: Deps, caller: RowRiskCaller, at: RowPlace, rows: readonly WorkspaceRowRecord[]): Promise<ReadRisk> {
  const ownerGhii = caller.owner.includes('@') ? caller.owner : `${caller.owner}@${deps.config.nodeId}`;
  // An owner's REST `sub` is a bare name, which made the account holder in person read as an AI and get
  // the field (risk-read.ts, WHO IS AN AI); it is completed with the node. Every other principal (an
  // agent's GAII, an app, an extension, a receiver) is asked as it is.
  const principal = caller.principal.includes('@') || caller.principal.includes(':') ? caller.principal : `${caller.principal}@${deps.config.nodeId}`;
  return riskForRead(deps, riskReaderOf({ principal, ownerGhii, roles: caller.app ? [...caller.roles, 'app'] : caller.roles, ...(caller.extension ? { extension: caller.extension } : {}) }),
    rows.map((r) => ({ subject: subjectOf(at, r.rowId), text: contentRiskTextOf(r.body), from: lastWriterOf(r) })));
}
