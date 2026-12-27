/**
 * @file mcp/core-memory-patch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_memory_write with `patch` on the node MCP: a JSON Merge Patch of an existing
 *   object record, through services/memory-patch/patch.ts, the one implementation PATCH /v1/memory/:key
 *   runs. This door renders; every gate is the service's. The organism namespace rule runs inside the
 *   service here (organismChecked: false), since this door has no route middleware in front of it.
 *   The answer names the version, the bytes and the top-level fields patched, never the merged value,
 *   and the provenance the merged value was stamped with.
 * @structure patchFromWriteTool(deps, caller, agentGaii, args)
 * @usage if (mode.mode === 'patch') return patchFromWriteTool({ storage, config, peers }, caller(), agentGaii, args);
 * @version-history
 *   2026-12-26 — ttl_hours takes null, which keeps the record with no end (security review U8, C4).
 *   v1.1.0 — 2026-12-15 — Takes ai_provenance and ai_provenance_id for the merged value, and the answer
 *     carries the stamp the merged value got, also when nothing was declared (as a value write does).
 *   v1.0.0 — 2026-11-09 — Initial.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import type { CallerContext } from '../services/caller-context.js';
import { patchMemoryRecord } from '../services/memory-patch/patch.js';
import { readerForAgent } from '../services/classification/reader.js';
import { toolError } from './tool-error.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import type { DeclaredProvenance } from '../services/ai-provenance/provenance.js';

export interface WriteToolPatchArgs {
    key: string;
    patch: unknown;
    visibility?: string;
    tags?: string[];
    /** Null keeps the record with no end; left out, it keeps the lifetime it has. */
    ttl_hours?: number | null;
    owner_scope?: boolean;
    expected_version?: number;
    /** The caller's declaration for the merged value, already parsed (toDeclaredProvenance). */
    declared_provenance?: DeclaredProvenance;
    ai_provenance_id?: string;
}

/** Run the patch and render the tool result. */
export async function patchFromWriteTool(
    deps: { storage: Storage; config: AimeatConfig; peers?: Map<string, PeerInfo> },
    caller: CallerContext,
    agentGaii: string,
    args: WriteToolPatchArgs,
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: true }> {
    const out = await patchMemoryRecord(deps, {
        auth: caller.auth, caller, reader: readerForAgent(deps, agentGaii, caller.scopes), organismChecked: false,
    }, {
        key: args.key, patch: args.patch, ifVersion: args.expected_version,
        visibility: args.visibility, tags: args.tags, ttlHours: args.ttl_hours, ownerScope: args.owner_scope === true,
        ...(args.declared_provenance ? { declaredProvenance: args.declared_provenance } : {}),
        ...(args.ai_provenance_id ? { declaredProvenanceId: args.ai_provenance_id } : {}),
    });
    if (!out.ok) {
        const details = out.details !== undefined ? ` ${JSON.stringify(out.details)}` : '';
        return { ...toolError(out.code, out.message + details) };
    }
    // The merged value is NOT echoed: a patch exists so a large record does not travel whole, and an
    // answer carrying it back would put the whole record into the AI's context on every edit.
    const { value: _merged, ...rest } = out.data;
    void _merged;
    // With no declaration the service echoes nothing; the stamp the merged value got is shown here,
    // as the value write shows it, so the caller sees what saying nothing recorded.
    const stamp = rest.ai_provenance === undefined && typeof rest.ai_provenance_id === 'string'
        ? await writeProvenanceEcho(deps.storage, deps.config, rest.ai_provenance_id) : {};
    return { content: [{ type: 'text', text: JSON.stringify({
        patched: true, ...rest, ...stamp,
        fields: Object.keys(args.patch as Record<string, unknown>),
        read_whole: 'aimeat_memory_read with this key, when you need the whole record',
    }) }] };
}
