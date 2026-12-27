/**
 * @file errors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal a document signing call answers, and what every such call needs.
 * @structure DocsignCtx · DocsignError
 * @usage import { DocsignCtx } from '../docsign-record/errors.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from docsign/internal/request-types.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';

export interface DocsignCtx { storage: Storage; config: AimeatConfig }

export class DocsignError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) { super(message); }
}
