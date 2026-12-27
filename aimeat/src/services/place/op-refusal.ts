/**
 * @file op-refusal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal a workspace operation answers.
 * @structure WorkspaceOpRefusal · refuse
 * @usage import { WorkspaceOpRefusal } from '../place/op-refusal.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from workspace/ops-caller.ts unchanged (folder boundaries, phase 4).
 */

/** A refusal, with the status and code the HTTP doors send for the same thing. */
export interface WorkspaceOpRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }

export const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): WorkspaceOpRefusal =>
    ({ ok: false, status, code, message, ...(details ? { details } : {}) });
