/**
 * @file src/storage/types/approvals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pending approval (the Gate primitive) of an organism, and what a write of one takes.
 *   Moved out of types/organisms-federation.ts at the 800-line limit.
 * @structure PendingApprovalRecord · PendingApprovalUpdate · PendingApprovalExpect
 * @usage import type { PendingApprovalRecord } from '../storage/interface.js';
 * @version-history
 *   v1.0.0 — 2026-12-25 — PendingApprovalRecord moved here unchanged. PendingApprovalUpdate and
 *     PendingApprovalExpect: the conditional write of an approval (security review portion 59).
 */

/**
 * Phase 4 — Gate primitive. A durable human-approval checkpoint for a consequential action an
 * agent (or the flow) wants to take inside an organism workspace. Created when a gate's
 * condition fires (or an `alwaysGate` action is requested); resolved by an approver. Every
 * resolution writes a decision-log entry + audit. `arguments` holds the proposed change
 * (e.g. the data model, the email payload, the plan diff) so the approver can view/edit it.
 */
export interface PendingApprovalRecord {
  id: string;
  organismId: string;
  flowGateId?: string;        // gate id from manifest flow.gates[] (omitted for ad-hoc gates)
  stageId?: string;           // the guarded flow stage id, if any
  actor: string;              // GAII/identity that requested the action
  action: string;             // e.g. 'flow:advance' | 'data-model-change' | 'deliverable:accept' | 'egress' | 'spend'
  arguments?: Record<string, unknown>;  // the proposed change payload (viewed/edited by the approver)
  risk: 'low' | 'medium' | 'high';
  approverRole: 'owner' | 'admin' | 'member';
  prompt?: string;            // human-facing question
  status: 'pending' | 'approved' | 'rejected' | 'edited';
  decidedBy?: string;         // owner name / GHII that resolved it
  decidedAt?: string;
  resolutionNote?: string;
  deadline?: string;          // ISO; durable pause — on expiry the expiry job escalates it
  createdAt: string;
  updatedAt: string;
}

/** What updatePendingApproval writes; null takes a decision's own fields off the row again. */
export type PendingApprovalUpdate = Omit<Partial<PendingApprovalRecord>, 'decidedBy' | 'decidedAt' | 'resolutionNote'> & {
  decidedBy?: string | null;
  decidedAt?: string | null;
  resolutionNote?: string | null;
};

/** What the stored approval must still be for the write to happen: each field that is present. */
export interface PendingApprovalExpect {
  status?: PendingApprovalRecord['status'];
  /** The arguments as the caller read them, for a writer that stores a changed copy of them. */
  arguments?: PendingApprovalRecord['arguments'];
}
