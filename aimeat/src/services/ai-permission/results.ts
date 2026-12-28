/**
 * @file src/services/ai-permission/results.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The log row of a person's yes to what an AI wrote, where a permission is written down: which
 *   program's work was taken into the material, who took it, and when. Written by the publish of a draft
 *   (workspace/operations/gate.ts) and by the acceptance of a proposal (team/proposals.ts).
 *
 *   An AI that publishes its own work writes no row: nobody approved it.
 *
 *   The row belongs to the organism. When the person who approved deletes their account, it stays, with the
 *   pseudonym in the place of their identity (services/team/erasure.ts).
 * @structure ApprovedByPerson · noteResultApproved
 * @version-history
 *   v1.0.1 — 2026-12-28 — The label's name lives with the log (APPROVED_RESULT_LABEL in classification/audit.ts).
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { APPROVED_RESULT_LABEL, recordClassificationAudit } from '../classification/audit.js';
import { placeKey, programOfAgent } from '../classification/permission-gate.js';
import { readAiPermission, ruleAt } from '../ai-permission-record/record.js';

export interface ApprovedByPerson {
  orgId: string;
  ws: string | null;
  /** The agent that wrote it, or the program when the writer kept only that. */
  writer?: string;
  /** The id of the statement about how the content was made (ai_provenance), which names the agent. */
  statement?: string;
  program?: string;
  /** The person's identity. An agent here means nobody approved, and nothing is written. */
  approver: string;
  /** The kind of the thing, never its words. */
  what: string;
}

/** Never throws: the approval itself has happened already. */
export async function noteResultApproved(storage: Storage, r: ApprovedByPerson): Promise<void> {
  if (r.approver.includes('#') || (!r.program && !r.statement && !r.writer?.includes('#'))) return;
  try {
    if (!ruleAt(await readAiPermission(storage, r.orgId), r.ws)) return;
    // A workspace keeps an agent's draft under its owner; who wrote it is in the draft's statement.
    const writer = r.writer?.includes('#') ? r.writer : r.statement ? (await storage.getAiProvenance(r.statement))?.principal : undefined;
    if (!r.program && !writer?.includes('#')) return;
    const program = r.program || programOfAgent(await storage.getAgent(writer!));
    recordClassificationAudit({
      scope: `organism:${r.orgId}`, ownerGaii: r.approver, kind: 'memory', key: placeKey(r.ws), label: APPROVED_RESULT_LABEL,
      reader: `program:${program || 'unknown'}`, readerKind: 'ai', action: 'changed', purpose: r.what,
    });
  } catch (err) {
    logger.warn('ai-permission: an approved result was not logged', { orgId: r.orgId, error: String(err) });
  }
}
