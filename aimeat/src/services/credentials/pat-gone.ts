/**
 * @file pat-gone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer for an access token that no longer exists.
 * @structure PAT_GONE
 * @usage import { PAT_GONE } from '../credentials/pat-gone.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from owner/pat-approvals.ts unchanged (folder boundaries, phase 4).
 */

/** The refusal when the access token an approving session runs on is revoked or expired. */
export const PAT_GONE = 'The access token this session runs on is revoked or expired';
