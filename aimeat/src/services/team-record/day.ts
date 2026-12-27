/**
 * @file day.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads a calendar day from what a caller gave.
 * @structure parseDay
 * @usage import { parseDay } from '../team-record/day.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from team/expiry.ts unchanged (folder boundaries, phase 4).
 */

/** A day as YYYY-MM-DD, or null. The day ends at its last moment in UTC. */
export function parseDay(raw: unknown): string | null {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
    const t = Date.parse(`${raw.trim()}T23:59:59Z`);
    return Number.isFinite(t) ? raw.trim() : null;
}
