/**
 * @file src/utils/memory-write-mode.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which write aimeat_memory_write was asked for: a whole `value` (POST /v1/memory) or a
 *   partial `patch` (PATCH /v1/memory/:key, JSON Merge Patch). One decision for the node MCP and the
 *   CLI dispatch behind the connector, so the two doors cannot read the same call two ways.
 *
 *   Exactly one of the two is given. A patch takes no `group_id` and no `workspace_refs` (the record keeps its own):
 *   given alongside a patch it is refused rather than dropped in silence, because a dropped parameter
 *   is a call that succeeds having done less than it was asked. A patch takes `ai_provenance` and
 *   `ai_provenance_id` as a value write does; the declaration describes the merged value
 *   (services/memory-patch/patch.ts).
 * @structure memoryWriteMode()
 * @usage
 *   const mode = memoryWriteMode(args);
 *   if ('error' in mode) return toolError(mode.error.code, mode.error.message);
 * @version-history
 *   v1.2.0 — 2027-01-02 — A patch takes no workspace_refs, for the reason it takes no group_id (Core DATA-06).
 *   v1.1.0 — 2026-12-15 — A patch takes ai_provenance and ai_provenance_id. The refusal did not prevent a
 *     stamp: the merged value was stamped as the writer's own default, so a chat relaying a person's
 *     facts got a record marked model-written, while the tool description told it to declare.
 *   v1.0.1 — 2026-11-21 — The patch refusal gives the reason of the field given only: ai_provenance
 *     was told that a record at a group keeps its group.
 *   v1.0.0 — 2026-11-09 — Initial (aimeat_memory_write `patch`).
 */

export type MemoryWriteMode =
    | { mode: 'value' }
    | { mode: 'patch' }
    | { error: { code: 'INVALID_INPUT'; message: string } };

const given = (input: Record<string, unknown>, k: string): boolean => input[k] !== undefined;

/** The write this call asks for, or why it is refused. */
export function memoryWriteMode(input: Record<string, unknown>): MemoryWriteMode {
    const hasValue = given(input, 'value');
    const hasPatch = given(input, 'patch');
    if (hasValue && hasPatch) {
        return { error: { code: 'INVALID_INPUT', message: 'Give either value (the whole new record) or patch (the fields to change), not both.' } };
    }
    if (!hasValue && !hasPatch) {
        return { error: { code: 'INVALID_INPUT', message: 'Give value (the whole new record) or patch (the fields to change).' } };
    }
    if (hasValue) return { mode: 'value' };
    if (given(input, 'group_id')) {
        return { error: { code: 'INVALID_INPUT', message: 'A patch takes no group_id: a record at a group keeps its group. Leave it out, or write the whole value.' } };
    }
    if (given(input, 'workspace_refs')) {
        return { error: { code: 'INVALID_INPUT', message: 'A patch takes no workspace_refs: a record at a workspace keeps its workspaces. Leave it out, or write the whole value.' } };
    }
    return { mode: 'patch' };
}
