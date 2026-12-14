/**
 * @file src/services/schedule/self-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's report of the recurring jobs it runs outside AIMEAT (its own cron or
 *   heartbeat): the whole current set, stored as the memory record agents.{name}.scheduler, which the
 *   owner's scheduler view reads, and a `scheduler` change event so an open Agents page shows it at once.
 *   One function for the node MCP tool aimeat_schedule_report_internal and for
 *   PUT /v1/schedules/self-report, which the CLI and connector tool call.
 * @structure reportOwnSchedules(deps, caller, input) → SelfReportResult
 * @usage const r = await reportOwnSchedules({ storage, config }, view, { agentName, entries, pipeline });
 * @version-history
 *   2026-12-14 — Initial. Moved out of mcp/agent-schedules.ts. The CLI tool wrote the record through
 *     POST /v1/memory, which sent only a `memory` event, so the owner's page showed the report after a reload.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { writeMemoryRecord } from '../memory/write.js';
import { emitChange } from '../event-bus.js';

/** Who reports: the session's principal view. */
export interface SelfReportCaller { principal: string; owner: string; roles: string[]; scopes: string[] }

export interface SelfReportInput {
    /** The reporting agent's name: the record is agents.{name}.scheduler. */
    agentName: string;
    /** The whole current set; an entry without an id gets one. */
    entries: Array<Record<string, unknown>>;
    /** Which surface this came from, for the provenance record. */
    pipeline: string;
}

export type SelfReportResult =
    | { ok: true; data: { reported: true; count: number; key: string } }
    | { ok: false; status: number; code: string; message: string };

export async function reportOwnSchedules(
    deps: { storage: Storage; config: AimeatConfig },
    caller: SelfReportCaller,
    input: SelfReportInput,
): Promise<SelfReportResult> {
    const key = `agents.${input.agentName}.scheduler`;
    const entries = input.entries.map(e => ({ id: typeof e.id === 'string' && e.id ? e.id : randomUUID(), ...e }));
    // The report is a memory record, so it answers to memory's rules: the value-size limit, the key
    // ceiling, the byte budget, the archive guard and the schema lock.
    const written = await writeMemoryRecord(deps, { ...caller, targetGaii: caller.principal }, {
        key,
        value: { version: 1, updatedAt: new Date().toISOString(), entries },
        visibility: 'owner',
        tags: ['scheduler', 'internal'],
        pipeline: input.pipeline,
        ownerScoped: true,
    });
    if (!written.ok) return { ok: false, status: written.status, code: written.code, message: written.message };
    emitChange('scheduler');
    return { ok: true, data: { reported: true, count: entries.length, key } };
}
