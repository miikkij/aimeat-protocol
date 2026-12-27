/**
 * @file limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits one extension run has.
 * @structure ExtensionLimits
 * @usage import { ExtensionLimits } from '../extension-record/limits.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from extension/ctx-contract.ts unchanged (folder boundaries, phase 4).
 */

export interface ExtensionLimits {
    memoryMb: number;
    /** The CPU limit: the interrupt handler stops guest code that runs longer. */
    timeoutMs: number;
    /**
     * The wall-clock limit of the whole run, waiting on host calls included. Absent: twelve times
     * timeoutMs, at least one minute (extensionWallClockMs in extension-runtime.ts; QA audit S7-02).
     */
    wallClockMs?: number;
    maxApiCalls: number;
    /** How much of one answer ctx.fetch reads, raw and inflated. Absent on a record whose manifest named none: the 4 MB default applies. */
    fetchMaxBytes?: number;
}
